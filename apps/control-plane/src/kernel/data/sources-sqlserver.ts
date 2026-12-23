import { type Kysely, sql } from "@volvel/db";
import {
  noSnapshotWords,
  SQLSERVER_TYPE_SQL,
  type SqlServerIsolation,
  sqlserverColumnType,
} from "@volvel/manifest";
import { readOnlyWords } from "./dialect.js";
import type { ColumnMeta, RowTarget } from "./rows.js";

/**
 * A SQL Server source as the control plane reads it (#591): its tables from the catalog, through
 * SQL Server's half of the one type map, and how consistent a copy of it can be. Read-only: every
 * table says so, in the words a write is refused in.
 */

// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
type AnyDb = Kysely<any>;

interface CatalogColumn {
  table_name: string;
  column_name: string;
  type: string;
  collation: string | null;
  is_nullable: boolean;
  has_default: boolean;
}

/** The tables and views of a SQL Server source's schema, as the row layer reads them. */
export async function sqlserverTables(db: AnyDb, schema: string): Promise<RowTarget[]> {
  // The catalog shows a login only what it may read. An alias type is read as its base type, as a
  // Postgres domain is; `rowversion` is named `timestamp` there.
  const columns = await sql<CatalogColumn>`
    select o.name as table_name, c.name as column_name,
      ${sql.raw(SQLSERVER_TYPE_SQL)} as type,
      c.collation_name as collation,
      c.is_nullable,
      cast(case when c.default_object_id <> 0 or c.is_identity = 1 or c.is_computed = 1
        or c.system_type_id = 189 then 1 else 0 end as bit) as has_default
    from sys.objects o
    join sys.schemas s on s.schema_id = o.schema_id
    join sys.columns c on c.object_id = o.object_id
    left join sys.types t on t.user_type_id = c.user_type_id
    where s.name = ${schema} and o.type in ('U', 'V') and o.is_ms_shipped = 0
    order by o.name, c.column_id
  `.execute(db);
  // A primary key of one column is the row's key; without one, a unique constraint of one column
  // that is never empty.
  const keys = await sql<{ table_name: string; column_name: string; is_primary: boolean }>`
    select o.name as table_name, c.name as column_name, i.is_primary_key as is_primary
    from sys.indexes i
    join sys.objects o on o.object_id = i.object_id
    join sys.schemas s on s.schema_id = o.schema_id
    join sys.index_columns ic on ic.object_id = i.object_id and ic.index_id = i.index_id
      and ic.key_ordinal = 1
    join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
    where s.name = ${schema} and (i.is_primary_key = 1 or (i.is_unique_constraint = 1 and c.is_nullable = 0))
      and not exists (select 1 from sys.index_columns k
        where k.object_id = i.object_id and k.index_id = i.index_id and k.key_ordinal > 1)
    order by o.name, i.is_primary_key desc, c.column_id
  `.execute(db);
  const names = [...new Set(columns.rows.map((column) => column.table_name))];
  const readOnly = readOnlyWords("sqlserver");
  return names.map((name) => {
    const key =
      keys.rows.find((one) => one.table_name === name && one.is_primary) ??
      keys.rows.find((one) => one.table_name === name);
    return {
      name,
      schema,
      table: name,
      key: key?.column_name ?? null,
      // Read-only, whatever its login may do (decision 0023, owner 2026-12-07).
      writes: { insert: false, update: false, delete: false },
      readOnly,
      managed: false,
      policy: { type: "open" as const },
      resourceId: null,
      connector: "sqlserver" as const,
      columns: columns.rows
        .filter((column) => column.table_name === name)
        .map((column): ColumnMeta => {
          const answer = sqlserverColumnType({ type: column.type });
          return {
            name: column.column_name,
            physicalName: column.column_name,
            type: answer.type ?? column.type,
            ...(answer.conversion ? { conversion: answer.conversion } : {}),
            sourceType: column.type,
            ...(column.collation ? { collation: column.collation } : {}),
            required: !column.is_nullable,
            hasDefault: column.has_default,
            writable: false,
          };
        }),
    };
  });
}

/**
 * How a copy of the database can be one moment (decision 0023 §5): snapshot isolation where the
 * database allows it; where only read committed snapshot is on, each statement is one moment;
 * otherwise read committed, which the source page and the run record say.
 */
export async function sqlserverIsolation(
  db: AnyDb,
): Promise<{ isolation: SqlServerIsolation; database: string }> {
  const found = await sql<{ snapshot: number; rcsi: boolean; name: string }>`
    select snapshot_isolation_state as snapshot, is_read_committed_snapshot_on as rcsi, name
    from sys.databases where database_id = db_id()
  `.execute(db);
  const row = found.rows[0];
  const database = row?.name ?? "";
  if (row?.snapshot === 1) return { isolation: "snapshot", database };
  return { isolation: row?.rcsi ? "read committed snapshot" : "read committed", database };
}

/** What the source page says of how a copy of it is read, when there is something to say. */
export async function sqlserverReadNote(db: AnyDb): Promise<string | undefined> {
  const { isolation, database } = await sqlserverIsolation(db);
  return isolation === "read committed" ? noSnapshotWords(database) : undefined;
}
