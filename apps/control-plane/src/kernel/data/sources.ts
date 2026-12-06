import { type Kysely, newId, openExternalPostgres, sql } from "@volvel/db";
import { sourceProblem } from "@volvel/manifest";
import type { Db, Trx } from "../audit.js";
import { checkHost, guardedLookup } from "../egress.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { openRow, sealRow } from "../execution/sealed.js";
import type { Kernel } from "../kernel.js";
import { type ColumnMeta, type RowTarget, translate } from "./rows.js";

// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
type AnyDb = Kysely<any>;

export interface SourceConfig {
  host: string;
  port?: number;
  database: string;
  user: string;
  /** The schema whose tables are offered. Default `public`. */
  schema?: string;
  ssl?: boolean;
}

export const sourceConfigSchema = {
  type: "object",
  properties: {
    host: { type: "string", minLength: 1, maxLength: 255 },
    port: { type: "integer", minimum: 1, maximum: 65535 },
    database: { type: "string", minLength: 1, maxLength: 63 },
    user: { type: "string", minLength: 1, maxLength: 63 },
    schema: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]*$", maxLength: 63 },
    ssl: { type: "boolean" },
  },
  required: ["host", "database", "user"],
  additionalProperties: false,
};

/** Open pools, one per binding as it currently stands. */
const pools = new Map<string, { stamp: string; db: AnyDb }>();

/**
 * Whether a stored password would reach somewhere other than where it was given: another host,
 * port or user, or a connection that is no longer encrypted (decision D10). It is then dropped,
 * unless it is given again.
 */
export function pointsElsewhere(was: SourceConfig, now: SourceConfig): boolean {
  return (
    was.host.toLowerCase() !== now.host.toLowerCase() ||
    (was.port ?? 5432) !== (now.port ?? 5432) ||
    was.user !== now.user ||
    (was.ssl === true && now.ssl !== true)
  );
}

export async function bindSource(
  kernel: Kernel,
  trx: Trx,
  id: { tenantId: string; workspaceId: string; path: string },
  config: SourceConfig,
  password: string | null | undefined,
) {
  const existing = await trx
    .selectFrom("data_source_binding")
    .select(["id", "credential", "config"])
    .where("workspace_id", "=", id.workspaceId)
    .where("path", "=", id.path)
    .executeTakeFirst();
  const rowId = existing?.id ?? newId();
  const row = { tenantId: id.tenantId, workspaceId: id.workspaceId, rowId, path: id.path };
  // Another address keeps no password that was given for the old one (D10).
  const dropped =
    password === undefined &&
    existing?.credential != null &&
    pointsElsewhere(existing.config as unknown as SourceConfig, config);
  if (password === undefined && existing?.credential && !dropped) {
    await openRow(kernel, trx, "data-source", row, existing.credential, "password");
  }
  const credential =
    password === undefined
      ? dropped
        ? null
        : (existing?.credential ?? null)
      : password === null
        ? null
        : await sealRow(kernel, trx, "data-source", row, password);
  if (existing) {
    await trx
      .updateTable("data_source_binding")
      .set({ config: JSON.stringify(config), credential, updated_at: new Date() })
      .where("id", "=", existing.id)
      .execute();
    return { created: false, credentialDropped: dropped };
  }
  await trx
    .insertInto("data_source_binding")
    .values({
      id: rowId,
      tenant_id: id.tenantId,
      workspace_id: id.workspaceId,
      path: id.path,
      config: JSON.stringify(config),
      credential,
      updated_at: new Date(),
    })
    .execute();
  return { created: true, credentialDropped: false };
}

/** The password a data source holds, opened. For copying it elsewhere. */
export async function readSourcePassword(
  kernel: Kernel,
  db: Db | Trx,
  id: { tenantId: string; workspaceId: string; path: string },
  row: { id: string; credential: Buffer | null },
) {
  return row.credential
    ? await openRow(kernel, db, "data-source", { ...id, rowId: row.id }, row.credential, "password")
    : null;
}

/**
 * A bound source as a worker reads it itself, for one task (decision 0018 §2): where it is, as
 * whom, and its password, opened. Nothing of it is kept by the worker past the task.
 */
export interface ServedSource {
  connector: "postgres";
  host: string;
  port: number;
  database: string;
  user: string;
  schema: string;
  ssl: boolean;
  password?: string;
}

/** The bound source at `path`, as `ServedSource`, or `undefined` when it is not bound. */
export async function servedSource(
  kernel: Kernel,
  db: Db | Trx,
  id: { tenantId: string; workspaceId: string; path: string },
): Promise<ServedSource | undefined> {
  const binding = await db
    .selectFrom("data_source_binding")
    .select(["id", "config", "credential"])
    .where("workspace_id", "=", id.workspaceId)
    .where("tenant_id", "=", id.tenantId)
    .where("path", "=", id.path)
    .executeTakeFirst();
  if (!binding) return undefined;
  const config = binding.config as unknown as SourceConfig;
  const password = await readSourcePassword(kernel, db, id, binding);
  return {
    connector: "postgres",
    host: config.host,
    port: config.port ?? 5432,
    database: config.database,
    user: config.user,
    schema: config.schema ?? "public",
    ssl: config.ssl === true,
    ...(password ? { password } : {}),
  };
}

/**
 * Where a tenant's bound sources are, for the worker host to open to that tenant's worker alone,
 * inside `WORKER_SOURCE_ALLOW` (decision 0018 §4). Each host and port once.
 */
export async function sourceReach(
  db: Db | Trx,
  tenantId: string,
): Promise<{ host: string; port: number }[]> {
  const rows = await sql<{ host: string; port: number }>`
    select distinct lower(config->>'host') as host, coalesce((config->>'port')::int, 5432) as port
    from data_source_binding
    where tenant_id = ${tenantId} and config->>'host' is not null
    order by 1, 2
    limit 200
  `.execute(db);
  return rows.rows;
}

/** A connection to a bound source. Pools are reused until the binding changes. */
export async function openSource(
  kernel: Kernel,
  db: Db,
  tenantId: string,
  workspaceId: string,
  path: string,
) {
  const binding = await db
    .selectFrom("data_source_binding")
    .selectAll()
    .where("workspace_id", "=", workspaceId)
    .where("tenant_id", "=", tenantId)
    .where("path", "=", path)
    .executeTakeFirst();
  if (!binding) throw notFound(`A binding for the data source ${path}`);
  const config = binding.config as unknown as SourceConfig;
  const stamp = binding.updated_at.toISOString();
  const open = pools.get(binding.id);
  if (open?.stamp === stamp) return { db: open.db, schema: config.schema ?? "public" };
  if (open) void open.db.destroy();
  const password = binding.credential
    ? await openRow(
        kernel,
        db,
        "data-source",
        { tenantId, workspaceId, rowId: binding.id, path },
        binding.credential,
        "password",
      )
    : undefined;
  // A host written as an address is never looked up, so it is checked here too.
  await checkHost(config.host);
  const connection = openExternalPostgres({
    host: config.host,
    port: config.port ?? 5432,
    database: config.database,
    user: config.user,
    password,
    ssl: config.ssl,
    // A host a tenant gave: reached only through the egress guard.
    lookup: guardedLookup,
  });
  pools.set(binding.id, { stamp, db: connection });
  return { db: connection, schema: config.schema ?? "public" };
}

/**
 * Runs something against a bound source, turning what the source refuses or cannot do into the
 * answers a caller can act on (a rows route, a widget and a script's run say the same words).
 */
export async function onSource<T>(
  kernel: Kernel,
  db: Db,
  at: { tenantId: string; workspaceId: string },
  path: string,
  run: (source: Awaited<ReturnType<typeof openSource>>) => Promise<T>,
): Promise<T> {
  try {
    return await run(await openSource(kernel, db, at.tenantId, at.workspaceId, path));
  } catch (error) {
    throw sourceFailure(path, translate(error));
  }
}

export async function closeSource(bindingId: string) {
  const open = pools.get(bindingId);
  pools.delete(bindingId);
  await open?.db.destroy();
}

export async function closeAllSources() {
  const open = [...pools.values()];
  pools.clear();
  await Promise.all(open.map((pool) => pool.db.destroy()));
}

/**
 * Problems reaching a source are the binding's, not Volvel's. The words are `sourceProblem`'s
 * (@volvel/manifest), which a worker reading a source for an extract says too (decision 0018).
 */
export function sourceFailure(path: string, error: unknown): unknown {
  if (error instanceof HttpError) return error;
  const problem = sourceProblem(path, error);
  return problem ? new HttpError(problem.status, problem.code, problem.message) : error;
}

/** The platform's type for a Postgres type, or null for one it can only show as text. */
function platformType(dataType: string): string | null {
  if (["text", "character varying", "character", "citext", "name"].includes(dataType))
    return "text";
  if (["integer", "bigint", "smallint"].includes(dataType)) return "integer";
  if (["numeric", "real", "double precision"].includes(dataType)) return "number";
  if (dataType === "boolean") return "boolean";
  if (dataType.startsWith("timestamp")) return "timestamp";
  if (dataType === "date") return "date";
  if (dataType === "json" || dataType === "jsonb") return "json";
  if (dataType === "uuid") return "uuid";
  return null;
}

interface SourceColumn {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  is_identity: string;
}

/** The tables of a source's schema, as the platform can read and write them. */
export async function sourceTables(db: AnyDb, schema: string): Promise<RowTarget[]> {
  const columns = await sql<SourceColumn>`
    select c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default, c.is_identity
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = ${schema} and t.table_type = 'BASE TABLE'
    order by c.table_name, c.ordinal_position
  `.execute(db);
  // Keys from the catalog, not information_schema: its table_constraints shows a table's
  // constraints only to a role with some privilege on it other than SELECT, so a role that may only
  // read, the safe way to bind a source, would see none (#540). A primary key of one column is the
  // row's key; without one, a unique constraint of one column that is never empty.
  const keys = await sql<{ table_name: string; column_name: string; primary: boolean }>`
    select c.relname as table_name, a.attname as column_name, k.contype = 'p' as primary
    from pg_catalog.pg_constraint k
    join pg_catalog.pg_class c on c.oid = k.conrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum = k.conkey[1]
    where n.nspname = ${schema} and k.contype in ('p', 'u') and cardinality(k.conkey) = 1
      and (k.contype = 'p' or a.attnotnull)
    order by c.relname, k.contype, a.attnum
  `.execute(db);
  // What the source's user may do to each table, asked once as they are listed. A session that is
  // read-only (the role's default_transaction_read_only, or a standby) writes nothing anywhere.
  const rights = await sql<{
    table_name: string;
    insert: boolean;
    update: boolean;
    delete: boolean;
    read_only: string;
  }>`
    select c.relname as table_name,
      has_table_privilege(c.oid, 'INSERT') as insert,
      has_table_privilege(c.oid, 'UPDATE') as update,
      has_table_privilege(c.oid, 'DELETE') as delete,
      current_setting('transaction_read_only') as read_only
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${schema} and c.relkind in ('r', 'p')
  `.execute(db);
  const names = [...new Set(columns.rows.map((column) => column.table_name))];
  return names.map((name) => {
    const key =
      keys.rows.find((candidate) => candidate.table_name === name && candidate.primary) ??
      keys.rows.find((candidate) => candidate.table_name === name);
    const right = rights.rows.find((candidate) => candidate.table_name === name);
    const readOnly = right?.read_only === "on";
    const writes = {
      insert: !readOnly && right?.insert === true,
      update: !readOnly && right?.update === true,
      delete: !readOnly && right?.delete === true,
    };
    return {
      name,
      schema,
      table: name,
      // Rows of a table with no single key column can be listed and added, not changed.
      key: key?.column_name ?? null,
      writes,
      ...(writes.insert || writes.update || writes.delete
        ? {}
        : {
            readOnly: readOnly
              ? "The data source's user may only read: its sessions are read-only."
              : "The data source's user may only read this table.",
          }),
      managed: false,
      policy: { type: "open" as const },
      resourceId: null,
      columns: columns.rows
        .filter((column) => column.table_name === name)
        .map((column): ColumnMeta => {
          const type = platformType(column.data_type);
          return {
            name: column.column_name,
            physicalName: column.column_name,
            type: type ?? column.data_type,
            required: column.is_nullable === "NO",
            hasDefault: column.column_default !== null || column.is_identity === "YES",
            writable: type !== null,
          };
        }),
    };
  });
}

export async function sourceTable(
  db: AnyDb,
  schema: string,
  path: string,
  table: string,
): Promise<RowTarget> {
  const found = (await sourceTables(db, schema)).find((candidate) => candidate.name === table);
  if (!found) throw notFound(`The table ${table} in the data source ${path}`);
  return found;
}

export function checkSourceConfig(issues: { path: string; message: string }[]) {
  if (issues.length > 0) throw badRequest("The data source's settings are not valid.", issues);
}
