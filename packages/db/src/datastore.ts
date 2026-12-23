import { createHash, createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { CompiledQuery, Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import copyStreams from "pg-copy-streams";
import { type JsonReader, typesWith } from "./json-types.js";
import { surviveLostConnections } from "./lost-connection.js";
import { closeOpenTransactions } from "./open-transaction.js";
import { type PoolStats, statsOf } from "./pool-stats.js";
import type { PlatformSchema } from "./schema.js";
import { inUtc } from "./utc.js";

/**
 * Where tenants' custom tables live: the platform database, or a dedicated
 * one. It has two ways in. `owner` owns the tables, changes their structure
 * and keeps their catalog. `rows` is signed in as a role that owns nothing,
 * so every table's row policy applies to whatever it does, and nothing run on
 * it can become the owner.
 */
export interface DataStore {
  /** True for the platform database itself. */
  readonly shared: boolean;
  readonly owner: Kysely<PlatformSchema>;
  readonly rows: Kysely<PlatformSchema>;
  /**
   * The same role as `rows`, on a pool of its own for model runs (decision 0012 §6): a run's
   * statement may take minutes, and never holds a connection a row request or a query needs.
   */
  readonly models: Kysely<PlatformSchema>;
  /** The role `rows` signs in as. Workspace tables are granted to it. */
  readonly role: string;
  /**
   * An owner connection for copying a landed chunk into its staging table (decision 0016 §6), or
   * nothing when every one is copying: a chunk is told to wait, never queued. Made lazily, on a
   * pool of their own, so a chunk never holds a connection a row request or a deploy needs.
   */
  landing(): Promise<LandingConnection> | undefined;
  /**
   * Signs a claim of who is asking, for `app.claim`. Row policies read the
   * claim through `vx.claim()`, which checks the signature against a key the
   * `rows` role cannot read: so nothing run on `rows` can say it is someone else.
   */
  sign(claim: string): string;
  /** How the `rows` pool is doing. */
  rowStats(): PoolStats;
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** An owner connection lent for copying one chunk. Give it back with `release`, once. */
export interface LandingConnection {
  readonly client: pg.PoolClient;
  /** Gives it back; with an error, the connection is closed instead of reused. */
  release(error?: Error): void;
}

/**
 * A stream that takes the rows of `copy … from stdin` on a connection: what is piped into it is
 * sent to Postgres as it comes. Its `rowCount` is Postgres's count once it has finished.
 */
export function copyIn(client: pg.PoolClient, statement: string) {
  return client.query(copyStreams.from(statement));
}

/**
 * Where landed rows wait for their write (decision 0016 §2): one unlogged table for each session,
 * made when it opens, and the ledger of the chunks each took. Owned by the owner role, which alone
 * copies into them; the data role may use the schema, and read a session's table only as its
 * table's build. Unlogged, so landing writes no WAL; a crash restart empties them, which the
 * commit finds by comparing the ledger with the platform's counts.
 */
const LANDING = `
create schema if not exists vx_landing;
revoke all on schema vx_landing from public;
create unlogged table if not exists vx_landing.chunk (
  session uuid not null,
  sequence integer not null,
  rows integer not null,
  bytes bigint not null,
  taken_at timestamptz not null default now(),
  primary key (session, sequence)
);
revoke all on vx_landing.chunk from public;
`;

/** The sign-in for row requests in one database. Named after it, so two instances on one server never share one. */
export function dataRoleName(database: string): string {
  return `vxd_${createHash("sha256").update(database).digest("hex").slice(0, 20)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The name of the statement trigger that marks a workspace table changed (decision 0014 §5). */
export const CHANGE_TRIGGER = "vx_changed";

/**
 * Where every workspace table says it changed (#423). The migration
 * `0120_table_change_marks.sql` makes the same in the platform database. A
 * statement trigger on each table appends a row to `data_change`; only the
 * fold writes `data_mark`, so writers never wait for each other.
 */
const CHANGES = `
create table if not exists data_change (
  table_id uuid not null,
  at timestamptz not null
);
create table if not exists data_mark (
  table_id uuid primary key references data_table (id) on delete cascade,
  sequence bigint not null check (sequence >= 0),
  changed_at timestamptz not null,
  folded_at timestamptz not null
);
create or replace function data_table_changed() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $changed$
begin
  insert into public.data_change (table_id, at) values (tg_argv[0]::uuid, clock_timestamp());
  return null;
end
$changed$;
revoke all on function data_table_changed() from public;
revoke all on data_change, data_mark from public;
create table if not exists data_model_write (
  model_run_id uuid primary key,
  table_id uuid not null,
  written_at timestamptz not null default now()
);
revoke all on data_model_write from public;
`;

/**
 * Puts the change trigger on every workspace table the catalog knows that lacks it, or
 * has it for another catalog ID: tables made by an earlier version, or restored from a
 * dump made before it. Run when a store is set up, in the platform database too.
 */
const MARK_EVERY_TABLE = `
do $marks$
declare
  found record;
begin
  for found in
    select d.id, n.nspname as schema, c.relname as name
    from data_table d
    join pg_namespace n on n.nspname = 'ws_' || replace(d.workspace_id::text, '-', '')
    join pg_class c on c.relnamespace = n.oid and c.relname = d.physical_name and c.relkind = 'r'
    where not exists (
      select 1 from pg_trigger g
      where g.tgrelid = c.oid and g.tgname = '${CHANGE_TRIGGER}'
        and g.tgargs = convert_to(d.id::text, 'UTF8') || decode('00', 'hex')
    )
  loop
    execute format('drop trigger if exists ${CHANGE_TRIGGER} on %I.%I', found.schema, found.name);
    execute format(
      'create trigger ${CHANGE_TRIGGER} after insert or update or delete or truncate on %I.%I '
      'for each statement execute function public.data_table_changed(%L)',
      found.schema, found.name, found.id
    );
  end loop;
end
$marks$;
`;

/**
 * The statement that puts the change trigger on one workspace table. Every place that
 * makes a workspace table runs it, in the transaction that makes the table.
 */
export function changeTrigger(schema: string, table: string, tableId: string) {
  // A trigger's argument takes no bound parameter: it is written into the statement.
  if (!UUID.test(tableId)) throw new Error(`A table's catalog ID is not a UUID: ${tableId}`);
  return sql`create trigger ${sql.id(CHANGE_TRIGGER)} after insert or update or delete or truncate on ${sql.id(schema, table)} for each statement execute function public.data_table_changed(${sql.lit(tableId)})`;
}

/**
 * The catalog of custom tables, for a dedicated database. In the platform
 * database the migrations create the same two tables. A test holds the two
 * definitions to each other.
 */
const CATALOG = `
create table if not exists data_table (
  id uuid primary key,
  tenant_id uuid not null,
  workspace_id uuid not null,
  resource_id uuid,
  name text not null,
  physical_name text not null,
  status text not null check (status in ('active', 'retired')),
  policy jsonb not null default '{"type": "open"}',
  previous_names text[] not null default '{}',
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, physical_name)
);
create unique index if not exists data_table_name_idx on data_table (workspace_id, name) where status = 'active';
create index if not exists data_table_tenant_idx on data_table (tenant_id);
create table if not exists data_column (
  id uuid primary key,
  table_id uuid not null references data_table (id) on delete cascade,
  name text not null,
  physical_name text not null,
  type text not null,
  required boolean not null default false,
  is_unique boolean not null default false,
  default_value jsonb,
  reference_table text,
  previous_names text[] not null default '{}',
  status text not null check (status in ('active', 'retired')),
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  unique (table_id, physical_name)
);
create unique index if not exists data_column_name_idx on data_column (table_id, name) where status = 'active';
alter table data_column add column if not exists options jsonb;
alter table data_column add column if not exists on_delete text;
alter table data_column add column if not exists position integer;
alter table data_table add column if not exists display_column text;
alter table data_table add column if not exists managed_in text;
alter table data_table add column if not exists built_by text;
${CHANGES}`;

/**
 * How row policies learn who is asking (Decision 0003, guard 5). The control
 * plane sets `app.claim` to a JSON object followed by a dot and a signature.
 * `vx.claim()` checks the signature with a key kept where the `rows` role
 * cannot go, and gives the object. A claim that is not signed, or is out of
 * date, raises. No claim at all is nobody: an object with nothing in it.
 */
const CLAIMS = `
create schema if not exists vx;
revoke all on schema vx from public;
create table if not exists vx.claim_key (
  one boolean primary key default true check (one),
  key bytea not null
);
revoke all on vx.claim_key from public;
create or replace function vx.claim() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $claim$
declare
  given text := current_setting('app.claim', true);
  body text;
  signing bytea;
  claim jsonb;
begin
  if given is null or given = '' then
    return '{}'::jsonb;
  end if;
  if length(given) < 66 or substr(given, length(given) - 64, 1) <> '.' then
    raise exception 'The claim of who is asking is not signed.' using errcode = '28000';
  end if;
  body := left(given, length(given) - 65);
  select key into signing from vx.claim_key;
  if signing is null
    or encode(sha256(signing || sha256(signing || convert_to(body, 'UTF8'))), 'hex') <> right(given, 64)
  then
    raise exception 'The claim of who is asking is not signed.' using errcode = '28000';
  end if;
  claim := body::jsonb;
  if (claim ->> 'exp')::numeric < extract(epoch from clock_timestamp()) then
    raise exception 'The claim of who is asking is out of date.' using errcode = '28000';
  end if;
  return claim;
end
$claim$;
revoke all on function vx.claim() from public;
-- A UUIDv7 made of built-in functions only, so Postgres 16 has it (\`uuidv7()\` came in 18): the
-- ID a model's run gives each row it adds (decision 0012 §3), as Volvel's own IDs are v7.
create or replace function vx.uuid7() returns uuid
language sql volatile parallel safe set search_path = pg_catalog as $uuid7$
  select encode(
    set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
      placing substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
      from 1 for 6), 52, 1), 53, 1),
    'hex')::uuid
$uuid7$;
revoke all on function vx.uuid7() from public;
`;

/** The signature `vx.claim()` checks: two rounds of SHA-256 with the key in front, as hex. */
export function claimSignature(key: Buffer, claim: string): string {
  const inner = createHash("sha256").update(key).update(claim, "utf8").digest();
  return createHash("sha256").update(key).update(inner).digest("hex");
}

/** Serializes role and catalog set-up between replicas starting together. */
const SETUP_LOCK = 7_265_100_302;

export interface DataStoreOptions {
  connectionString: string;
  /**
   * The instance's secret. The role's password is derived from it and the
   * database's name, so it is never stored and every replica arrives at the same one.
   */
  secret: Buffer;
  /**
   * Whether to make sure the catalog, the role and its grants are in place. Off
   * only for a database that takes no writes: they were made when it last did.
   */
  setUp?: boolean;
  /** The platform database's own connection, when this store is that database. */
  platform?: Kysely<PlatformSchema>;
  maxConnections?: number;
  /** Connections for model runs (decision 0012 §6). Default 2. */
  modelConnections?: number;
  /** Owner connections for copying landed chunks (decision 0016 §6). Default 2. */
  landingConnections?: number;
  /**
   * The most a model's statement may spill to temporary files, in megabytes; 0 or left out for
   * Postgres's own. Set on each model connection when Postgres lets the data role have it.
   */
  modelTempFileLimitMb?: number;
  /** Reads the JSON in rows. Default: `JSON.parse`. */
  readJson?: JsonReader | undefined;
  onConnectionError?: (error: Error) => void;
}

function pool(
  connectionString: string,
  max: number,
  { onConnectionError: onError, readJson }: DataStoreOptions,
  name = "volvel-data",
) {
  const made = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    // A connection opened while the database took no writes keeps refusing them: renewed each minute.
    maxLifetimeSeconds: 60,
    connectionTimeoutMillis: 5_000,
    application_name: name,
    types: typesWith(readJson),
    ...inUtc,
  });
  // An idle connection the server closes must not take the control plane down.
  made.on("error", (error) => onError?.(error));
  return closeOpenTransactions(surviveLostConnections(made, onError), onError);
}

/**
 * Opens a data store, first making sure it is ready: the catalog exists, the
 * restricted role exists with the right password, and that role may use every
 * workspace table already there.
 */
export async function openDataStore(options: DataStoreOptions): Promise<DataStore> {
  const max = options.maxConnections ?? 10;
  const owner =
    options.platform ??
    new Kysely<PlatformSchema>({
      dialect: new PostgresDialect({
        pool: pool(options.connectionString, max, options),
      }),
    });
  try {
    const database = (await sql<{ name: string }>`select current_database() as name`.execute(owner))
      .rows[0]?.name as string;
    const role = dataRoleName(database);
    // Hex only, so it is safe to place in the statement, which cannot take a parameter here.
    const password = createHmac("sha256", options.secret)
      .update(`data-role:${database}`)
      .digest("hex");

    // Derived like the password: never stored here, and the same on every replica.
    const claimKey = createHmac("sha256", options.secret).update(`claim-key:${database}`).digest();

    const notGranted =
      options.setUp === false ? undefined : await setUp(owner, options, role, password, claimKey);

    const address = new URL(options.connectionString);

    address.username = role;
    address.password = password;
    const rowsPool = pool(address.toString(), max, options);
    const rows = new Kysely<PlatformSchema>({ dialect: new PostgresDialect({ pool: rowsPool }) });
    // Made lazily by `pg`: a store whose workspaces have no models opens none of these.
    const tempLimit = options.modelTempFileLimitMb ?? 0;
    let tempLimitRefused = false;
    const models = new Kysely<PlatformSchema>({
      dialect: new PostgresDialect({
        pool: pool(address.toString(), options.modelConnections ?? 2, options, "volvel-models"),
        // A model that spills to disk stops at the limit, not when the disk is full (#401). The
        // setting is Postgres's to allow: `temp_file_limit` is a superuser's unless it was granted
        // (`grant set on parameter`, Postgres 15), which `setUp` tries. Without it, a run goes on
        // under the server's own limit, and this is said once, with why it was not granted.
        ...(tempLimit > 0
          ? {
              onCreateConnection: async (connection) => {
                try {
                  await connection.executeQuery(
                    CompiledQuery.raw(`set temp_file_limit = '${Math.floor(tempLimit)}MB'`),
                  );
                } catch (error) {
                  if (!tempLimitRefused) {
                    tempLimitRefused = true;
                    options.onConnectionError?.(
                      new Error(
                        `Model runs have no limit on temporary files: Postgres refused MODEL_TEMP_FILE_LIMIT_MB (${(error as Error).message}).${notGranted ? ` Volvel could not give the data role the right to it: ${notGranted.message}.` : ""} Grant it to the data role with "grant set on parameter temp_file_limit to ${role}", or set it on the server.`,
                      ),
                    );
                  }
                }
              },
            }
          : {}),
      }),
    });
    // Owner connections for landed chunks, made when the first chunk comes.
    const landingMax = options.landingConnections ?? 2;
    let landingPool: pg.Pool | undefined;
    let lent = 0;
    const landing = (): Promise<LandingConnection> | undefined => {
      if (lent >= landingMax) return undefined;
      landingPool ??= pool(options.connectionString, landingMax, options, "volvel-landing");
      lent += 1;
      return landingPool.connect().then(
        (client) => {
          let given = false;
          return {
            client,
            release(error?: Error) {
              if (given) return;
              given = true;
              lent -= 1;
              client.release(error ?? false);
            },
          };
        },
        (error) => {
          lent -= 1;
          throw error;
        },
      );
    };
    return {
      shared: options.platform !== undefined,
      owner,
      rows,
      models,
      role,
      landing,
      sign: (claim) => `${claim}.${claimSignature(claimKey, claim)}`,
      rowStats: () => statsOf(rowsPool),
      async ping() {
        await sql`select 1`.execute(owner);
        await sql`select 1`.execute(rows);
      },
      async close() {
        await rows.destroy();
        await models.destroy();
        await landingPool?.end();
        if (!options.platform) await owner.destroy();
      },
    };
  } catch (error) {
    if (!options.platform) await owner.destroy().catch(() => {});
    throw error;
  }
}

/**
 * The names a table's row policies may have. A table with an owner or open policy has
 * `rows`; one with rules has the four others. Every place that finds or drops them uses this list.
 */
export const POLICY_NAMES = ["rows", "rows_read", "rows_insert", "rows_update", "rows_delete"];

/**
 * Lets the data role hold a limit on temporary files (#401). Only Postgres 15 and later know the
 * grant, and only an owner allowed to give it can: either may say no, which is answered, not
 * thrown. Every data role of the server has its right in one row of the catalog, and Postgres
 * refuses the second of two changes to it at one time: that refusal alone is tried again.
 */
async function grantTempLimit(
  trx: Kysely<PlatformSchema>,
  role: string,
): Promise<Error | undefined> {
  for (let tries = 1; ; tries += 1) {
    await sql`savepoint vx_temp_limit`.execute(trx);
    try {
      await sql`grant set on parameter temp_file_limit to ${sql.id(role)}`.execute(trx);
      await sql`release savepoint vx_temp_limit`.execute(trx);
      return undefined;
    } catch (error) {
      await sql`rollback to savepoint vx_temp_limit`.execute(trx);
      if (tries === 50 || !/tuple concurrently/.test((error as Error).message)) {
        return error as Error;
      }
      await sleep(Math.random() * 100);
    }
  }
}

/** Says which catalog a dedicated database has: the statements that made it, as a digest. */
const CATALOG_MARK = `volvel:${createHash("sha256").update(CATALOG).digest("hex")}`;
const MARK_CATALOG = `comment on table public.data_table is '${CATALOG_MARK}'`;

/**
 * Makes a dedicated database's catalog, or brings it up to this version's. Its statements lock the
 * catalog's tables also when they change nothing, and a deploy on another replica uses both: so
 * they run only for a catalog that another version made, once both tables are free.
 */
async function makeCatalog(trx: Transaction<PlatformSchema>): Promise<void> {
  const found = await sql<{ mark: string | null }>`
    select obj_description(to_regclass('public.data_table'), 'pg_class') as mark
    where to_regclass('public.data_table') is not null
      and to_regclass('public.data_column') is not null
  `.execute(trx);
  if (found.rows[0]?.mark === CATALOG_MARK) return;
  if (found.rows.length > 0) {
    await sql`lock table public.data_table, public.data_column in access exclusive mode`.execute(
      trx,
    );
  }
  await sql.raw(CATALOG).execute(trx);
  await sql.raw(MARK_CATALOG).execute(trx);
}

/** An advisory lock's key, made from some text. */
export const lockKey = (text: string) =>
  String(BigInt(`0x${createHash("sha256").update(text).digest("hex").slice(0, 15)}`));

/** Serializes the making of the schema that holds a workspace's tables, and the right to use it. */
export const workspaceSchemaLock = (workspaceId: string) =>
  lockKey(`ws:${workspaceId.replaceAll("-", "")}`);

/**
 * Makes sure the catalog exists, the role signs in with its password, and it may use every
 * workspace table. Answers why the role has no right to a limit on temporary files, if it has none.
 */
async function setUp(
  owner: Kysely<PlatformSchema>,
  options: DataStoreOptions,
  role: string,
  password: string,
  claimKey: Buffer,
): Promise<Error | undefined> {
  const notGranted = await owner.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(${SETUP_LOCK})`.execute(trx);
    if (!options.platform) await makeCatalog(trx);
    await sql.raw(CLAIMS).execute(trx);
    await sql.raw(LANDING).execute(trx);
    // The platform database has it from its migrations, which have run by now.
    await sql.raw(MARK_EVERY_TABLE).execute(trx);
    // Hex only, so it is safe to place in the statement.
    await sql
      .raw(
        `insert into vx.claim_key (key) values (decode('${claimKey.toString("hex")}', 'hex'))
         on conflict (one) do update set key = excluded.key`,
      )
      .execute(trx);
    const exists = await sql`select 1 from pg_roles where rolname = ${role}`.execute(trx);
    await sql
      .raw(
        `${exists.rows.length > 0 ? "alter" : "create"} role "${role}" login password '${password}'`,
      )
      .execute(trx);
    await sql`grant usage on schema vx to ${sql.id(role)}`.execute(trx);
    await sql`grant execute on function vx.claim() to ${sql.id(role)}`.execute(trx);
    await sql`grant execute on function vx.uuid7() to ${sql.id(role)}`.execute(trx);
    // A model's write reads its session's staging table, granted table by table (decision 0016 §2).
    await sql`grant usage on schema vx_landing to ${sql.id(role)}`.execute(trx);
    // A model's write says, in its own transaction, which run wrote it (decision 0014 §3): only
    // for the table its claim was signed to build (decision 0032). Made once for the role.
    await sql`grant insert on data_model_write to ${sql.id(role)}`.execute(trx);
    // The owner role owns the table, so its own reads are not filtered.
    const written = await sql`
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'data_model_write' and policyname = 'rows_insert'
        and ${role} = any (roles)
    `.execute(trx);
    // Only when it is off: the statement waits for every model's write that goes on, also to do nothing.
    const secured = await sql`
      select 1 from pg_class where oid = 'public.data_model_write'::regclass and relrowsecurity
    `.execute(trx);
    if (secured.rows.length === 0) {
      await sql`alter table data_model_write enable row level security`.execute(trx);
    }
    if (written.rows.length === 0) {
      await sql`drop policy if exists rows_insert on data_model_write`.execute(trx);
      await sql`create policy rows_insert on data_model_write for insert to ${sql.id(role)} with check (table_id::text = (select vx.claim()) ->> 'build')`.execute(
        trx,
      );
    }
    return grantTempLimit(trx, role);
  });
  await handOver(owner, role);
  return notGranted;
}

/** What Postgres says of something that was dropped after it was found: a table, a policy, a function. */
const GONE = new Set(["42P01", "42704", "42883", "3F000"]);

/**
 * Gives the data role what it lacks in workspaces' schemas: tables made before the role existed, by
 * an earlier version or in a restored database.
 *
 * A replica starts beside others that serve, and a deploy may be changing a table at that moment.
 * Postgres refuses the second of two transactions that change one table's entry in the catalog. So
 * what the role has already is not granted again, and each grant that is missing waits for its
 * table, in a transaction of its own that holds nothing a deploy could wait for in turn.
 */
async function handOver(owner: Kysely<PlatformSchema>, role: string): Promise<void> {
  const once = async (statements: (trx: Transaction<PlatformSchema>) => Promise<void>) => {
    for (let tries = 1; ; tries += 1) {
      try {
        return await owner.transaction().execute(async (trx) => {
          await sql`select pg_advisory_xact_lock(${SETUP_LOCK})`.execute(trx);
          await statements(trx);
        });
      } catch (error) {
        if (GONE.has((error as { code?: string }).code ?? "")) return;
        // A function or a schema has no lock to wait for: a deploy that changed it is waited out.
        if (tries === 50 || !/tuple concurrently/.test((error as Error).message)) throw error;
        await sleep(Math.random() * 100);
      }
    }
  };
  const schemas = await sql<{ name: string }>`
    select nspname as name from pg_namespace
    where nspname ~ '^ws_[0-9a-f]{32}$' and not has_schema_privilege(${role}, oid, 'usage')
  `.execute(owner);
  for (const { name } of schemas.rows) {
    await once(async (trx) => {
      await sql`select pg_advisory_xact_lock(${workspaceSchemaLock(name.slice("ws_".length))}::bigint)`.execute(
        trx,
      );
      await sql`grant usage on schema ${sql.id(name)} to ${sql.id(role)}`.execute(trx);
    });
  }
  const tables = await sql<{ schema: string; name: string; plain: boolean }>`
    select n.nspname as schema, c.relname as name, c.relkind in ('r', 'p') as plain
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname ~ '^ws_[0-9a-f]{32}$' and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and not (has_table_privilege(${role}, c.oid, 'select')
        and has_table_privilege(${role}, c.oid, 'insert')
        and has_table_privilege(${role}, c.oid, 'update')
        and has_table_privilege(${role}, c.oid, 'delete'))
  `.execute(owner);
  for (const { schema, name, plain } of tables.rows) {
    const table = sql.id(schema, name);
    await once(async (trx) => {
      if (plain) await sql`lock table ${table} in share update exclusive mode`.execute(trx);
      await sql`grant select, insert, update, delete on ${table} to ${sql.id(role)}`.execute(trx);
    });
  }
  // The functions a row rule that follows a reference calls (`rr_…`, no arguments), and no
  // others: only those that check the claim's workspace (decision 0032). One made before is
  // made again, or dropped, by the control plane's upgrade of the policies.
  const rules = await sql<{ schema: string; fn: string }>`
    select n.nspname as schema, p.proname as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname ~ '^ws_[0-9a-f]{32}$' and p.proname like 'rr\\_%' and p.pronargs = 0
      and p.prosrc like ${"%->> 'workspace') = '%"}
      and not has_function_privilege(${role}, p.oid, 'execute')
  `.execute(owner);
  for (const { schema, fn } of rules.rows) {
    await once(async (trx) => {
      await sql`grant execute on function ${sql.id(schema, fn)}() to ${sql.id(role)}`.execute(trx);
    });
  }
  // A restore under another database name leaves each policy handed to the old name's role.
  const policies = await sql<{ schema: string; table: string; name: string }>`
    select schemaname as schema, tablename as "table", policyname as name from pg_policies
    where schemaname ~ '^ws_[0-9a-f]{32}$' and policyname = any (${sql.val(POLICY_NAMES)})
      and not (${role} = any (roles))
  `.execute(owner);
  for (const policy of policies.rows) {
    await once(async (trx) => {
      await sql`alter policy ${sql.id(policy.name)} on ${sql.id(policy.schema, policy.table)} to ${sql.id(role)}`.execute(
        trx,
      );
    });
  }
}
