import { type Kysely, newId, openExternalMysql, openExternalPostgres, sql } from "@volvel/db";
import {
  type CopyFacts,
  copyFacts,
  filledSourceConfig,
  isSourceConnectorName,
  type MysqlSourceConfig,
  type PostgresSourceConfig,
  type PostgresType,
  type SourceColumnType,
  type SourceConfig,
  type SourceConnectorName,
  type SourceConversion,
  type SqlServerSourceConfig,
  sourceColumnType,
  sourceConnector,
  sourceConnectorTitle,
  sourcePointsElsewhere,
  sourceProblem,
  sourceSchema,
  validateJson,
} from "@volvel/manifest";
import { checkedConnect, checkedConnector, checkedSocket } from "@volvel/manifest/addresses";
import { float32Text } from "@volvel/manifest/source-types";
import { readJsonValue } from "@volvel/widgets/internal/json";
import type { Db, Trx } from "../audit.js";
import { checkHost, egressCheck } from "../egress.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { checkConfigShape } from "../execution/json-walk.js";
import { openRow, sealRow } from "../execution/sealed.js";
import type { Kernel } from "../kernel.js";
import { dialectOf } from "./dialect.js";
import { entraToken, forgetEntraToken, heldEntraTokens, readCertificate } from "./entra.js";
import { type ColumnMeta, type RowTarget, translate } from "./rows.js";
import { mysqlSourceTables } from "./sources-mysql.js";
import { sqlserverTables } from "./sources-sqlserver.js";

export type { SourceConfig } from "@volvel/manifest";

// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
type AnyDb = Kysely<any>;

/** The connector a binding row was made for: a row from before 0.12 is Postgres. */
export const boundConnector = (row: { connector?: string | null }): SourceConnectorName =>
  isSourceConnectorName(row.connector) ? row.connector : "postgres";

/** The connector a `data_source` definition declares: one from before 0.12 is Postgres. */
export const declaredConnector = (body: unknown): SourceConnectorName => {
  const named = (body as { connector?: unknown } | null | undefined)?.connector;
  return isSourceConnectorName(named) ? named : "postgres";
};

/** Open pools, one per binding as it currently stands. */
const pools = new Map<string, { stamp: string; db: AnyDb; schema: string }>();

/**
 * The kind of database each open pool is to, so that a table read from it is read in its dialect
 * whoever asks (`sourceTables`): the row layer, a widget's input, the assistant, a worker's read.
 */
const engines = new WeakMap<AnyDb, SourceConnectorName>();

/**
 * Whether a stored password would reach somewhere other than where it was given: another kind of
 * database, host, port or user, or a connection protected less than before (decision D10). It is
 * then dropped, unless it is given again. The rule is `sourcePointsElsewhere`'s (@volvel/manifest),
 * which the console's form asks too.
 */
export function pointsElsewhere(
  was: SourceConfig,
  now: SourceConfig,
  connectors: { was?: SourceConnectorName; now?: SourceConnectorName } = {},
): boolean {
  return sourcePointsElsewhere(
    { connector: connectors.was ?? "postgres", config: was },
    { connector: connectors.now ?? "postgres", config: now },
  );
}

/**
 * Binds the source at `id` to `config`, for a database of `connector`. The config is stored with
 * its port written out (decision 0023 §1).
 */
export async function bindSource(
  kernel: Kernel,
  trx: Trx,
  id: { tenantId: string; workspaceId: string; path: string },
  config: SourceConfig,
  password: string | null | undefined,
  connector: SourceConnectorName = "postgres",
  /**
   * Who reaches it, and the pool that reads it here (decision 0024 §1). Each left out keeps what
   * is stored; a new binding is reached by the instance, read by its definition's pool.
   */
  reaching: { reach?: SourceReach | undefined; pool?: string | null | undefined } = {},
): Promise<{ created: boolean; credentialDropped: boolean; reachChanged: boolean }> {
  checkConfigShape(config);
  const existing = await trx
    .selectFrom("data_source_binding")
    .select(["id", "credential", "config", "connector", "reach", "pool"])
    .where("workspace_id", "=", id.workspaceId)
    .where("path", "=", id.path)
    .executeTakeFirst();
  const rowId = existing?.id ?? newId();
  const row = { tenantId: id.tenantId, workspaceId: id.workspaceId, rowId, path: id.path };
  const stored = filledSourceConfig(connector, config);
  // Another address keeps no password that was given for the old one (D10).
  const dropped =
    password === undefined &&
    existing?.credential != null &&
    pointsElsewhere(existing.config as unknown as SourceConfig, stored, {
      was: boundConnector(existing),
      now: connector,
    });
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
  const reach = reaching.reach ?? existing?.reach ?? "instance";
  const pool = reaching.pool === undefined ? (existing?.pool ?? null) : reaching.pool;
  if (connector === "sqlserver") {
    checkSignIn(stored as SqlServerSourceConfig, password, reach, {
      kept: password === undefined && !dropped && existing?.credential != null,
      was: existing?.config as unknown as SourceConfig | undefined,
    });
  } else if (typeof password === "string" && password.length > MAX_PASSWORD) {
    throw badRequest(`The password is longer than ${MAX_PASSWORD} characters.`);
  }
  if (existing) {
    await trx
      .updateTable("data_source_binding")
      .set({
        config: JSON.stringify(stored),
        connector,
        credential,
        reach,
        pool,
        updated_at: new Date(),
      })
      .where("id", "=", existing.id)
      .execute();
    return {
      created: false,
      credentialDropped: dropped,
      reachChanged: reach !== existing.reach || pool !== existing.pool,
    };
  }
  await trx
    .insertInto("data_source_binding")
    .values({
      id: rowId,
      tenant_id: id.tenantId,
      workspace_id: id.workspaceId,
      path: id.path,
      config: JSON.stringify(stored),
      connector,
      credential,
      reach,
      pool,
      updated_at: new Date(),
    })
    .execute();
  return { created: true, credentialDropped: false, reachChanged: reach !== "instance" };
}

/** The longest password or client secret a binding takes. A certificate is up to 16 KB. */
const MAX_PASSWORD = 1000;

/**
 * Checks a SQL Server binding's sign-in against what is given with it, and fills in what a
 * certificate says of itself (decision 0025 §2): its thumbprint and end date, read from it when it
 * is given, kept with it while it is kept, and never taken from what the request says.
 */
function checkSignIn(
  config: SqlServerSourceConfig,
  secret: string | null | undefined,
  reach: SourceReach,
  stored: { kept: boolean; was: SourceConfig | undefined },
): void {
  const { signIn } = config;
  if (signIn.kind === "azure-identity") {
    // A worker's alone: never the instance's own identity (§6).
    if (reach !== "workers")
      throw badRequest(
        "The worker's Azure identity signs in only on a worker of your own running in Azure: set the source to be reached by workers only, with the pool of those workers.",
      );
    if (typeof secret === "string")
      throw badRequest(
        "The worker's Azure identity keeps no password or secret: leave the password out.",
      );
    return;
  }
  if (signIn.kind === "entra-certificate") {
    if (typeof secret === "string") {
      const read = readCertificate(secret);
      signIn.thumbprint = read.thumbprint;
      signIn.notAfter = read.notAfter;
      return;
    }
    const was =
      stored.was && "signIn" in stored.was && stored.was.signIn.kind === "entra-certificate"
        ? stored.was.signIn
        : undefined;
    delete signIn.thumbprint;
    delete signIn.notAfter;
    if (stored.kept && was?.thumbprint) {
      signIn.thumbprint = was.thumbprint;
      if (was.notAfter) signIn.notAfter = was.notAfter;
    }
    return;
  }
  if (typeof secret === "string" && secret.length > MAX_PASSWORD)
    throw badRequest(
      `The ${signIn.kind === "entra-secret" ? "client secret" : "password"} is longer than ${MAX_PASSWORD} characters.`,
    );
}

/** Who reaches a data source (decision 0024 §1): the instance itself, or only workers of its pool. */
export type SourceReach = "instance" | "workers";

/** A pool a binding may name: as a worker's pool is named, and not the default pool's own name. */
export const POOL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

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
 * The connector the deployed definition at `path` declares, or `undefined` where none is deployed
 * (a binding made before its definition arrives).
 */
async function deployedConnector(
  db: Db | Trx,
  workspaceId: string,
  path: string,
): Promise<SourceConnectorName | undefined> {
  // The definition at the binding's own exact path: a binding is kept by its path, and is checked
  // against what is declared at that path now, never a former one.
  const definition = await db
    .selectFrom("resource")
    .select("body")
    .where("workspace_id", "=", workspaceId)
    .where("kind", "=", "data_source")
    .where("path", "=", path)
    .executeTakeFirst();
  return definition ? declaredConnector(definition.body) : undefined;
}

/** The words for a binding made for another kind of database than its definition now declares. */
export function setUpAgainWords(
  path: string,
  bound: SourceConnectorName,
  declared: SourceConnectorName,
): string {
  return `The data source "${path}" was set up here for ${sourceConnectorTitle(bound)}, and is now declared as a ${sourceConnectorTitle(declared)} database. Set it up again under Data sources: nothing is sent to it until then.`;
}

/**
 * Refuses a binding that may not be used as it stands: one made for another kind of database than
 * its definition declares, whose settings would go to the wrong reader.
 */
export async function usableBinding(
  db: Db | Trx,
  workspaceId: string,
  path: string,
  binding: { connector?: string | null },
): Promise<SourceConnectorName> {
  const bound = boundConnector(binding);
  const declared = await deployedConnector(db, workspaceId, path);
  if (declared !== undefined && declared !== bound) {
    throw new HttpError(409, "source_set_up_again", setUpAgainWords(path, bound, declared));
  }
  return bound;
}

/**
 * A bound source as a worker reads it itself, for one task (decision 0018 §2): where it is, as
 * whom, and its password, opened. Nothing of it is kept by the worker past the task. A union by
 * `connector` (decision 0023 §1); SQL Server's sign-in is decision 0025's.
 */
export type ServedSource =
  | {
      connector: "postgres";
      host: string;
      port: number;
      database: string;
      user: string;
      schema: string;
      ssl: boolean;
      password?: string;
    }
  | {
      connector: "mysql";
      host: string;
      port: number;
      /** Also the schema whose tables are read. */
      database: string;
      user: string;
      tls: "verify" | "encrypt";
      password?: string;
    }
  | {
      connector: "sqlserver";
      host: string;
      port: number;
      database: string;
      schema: string;
      tls: "verify" | "encrypt";
      /**
       * How the worker signs in (decision 0025 §5): a SQL login and its password; a Microsoft
       * Entra token the control plane asked for, never the secret or certificate behind it; or
       * the worker's own Azure identity, which nothing here holds.
       */
      signIn: ServedSqlServerSignIn;
    };

/** How a worker signs in to a SQL Server it is served (decision 0025 §5). */
export type ServedSqlServerSignIn =
  | { kind: "sql-login"; user: string; password?: string }
  | { kind: "entra-token"; token: string; expiresAt: string }
  | { kind: "azure-identity"; clientId?: string };

/**
 * What a task reading the source at `id` may have been given, to clean a failed task's message
 * of (decision 0025 §5): the binding's secret, opened, and the Entra token held for it. Nothing is
 * asked of Entra here.
 */
export async function sourceSecrets(
  kernel: Kernel,
  db: Db | Trx,
  id: { tenantId: string; workspaceId: string; path: string },
): Promise<string[]> {
  const binding = await db
    .selectFrom("data_source_binding")
    .select(["id", "credential"])
    .where("workspace_id", "=", id.workspaceId)
    .where("tenant_id", "=", id.tenantId)
    .where("path", "=", id.path)
    .executeTakeFirst();
  if (!binding) return [];
  const secret = await readSourcePassword(kernel, db, id, binding);
  return [...(secret ? [secret] : []), ...heldEntraTokens(binding.id)];
}

/**
 * The bound source at `path`, as `ServedSource`, or `undefined` when it is not bound. A binding
 * made for another kind of database than its definition now declares is refused.
 */
export async function servedSource(
  kernel: Kernel,
  db: Db | Trx,
  id: { tenantId: string; workspaceId: string; path: string },
  /** How long the task that reads it may last: an Entra token served has that left (decision 0025 §4). */
  needMs = 0,
): Promise<ServedSource | undefined> {
  return (await servedSourceFor(kernel, db, id, needMs))?.source;
}

/**
 * `servedSource`, with whether its Entra token lives less than the task may last (`short`): a
 * token-lifetime policy can make it so, and the token is then served as it is (decision 0025 §4).
 */
export async function servedSourceFor(
  kernel: Kernel,
  db: Db | Trx,
  id: { tenantId: string; workspaceId: string; path: string },
  needMs = 0,
): Promise<{ source: ServedSource; short: boolean } | undefined> {
  const binding = await db
    .selectFrom("data_source_binding")
    .select(["id", "config", "credential", "connector", "updated_at"])
    .where("workspace_id", "=", id.workspaceId)
    .where("tenant_id", "=", id.tenantId)
    .where("path", "=", id.path)
    .executeTakeFirst();
  if (!binding) return undefined;
  const connector = await usableBinding(db, id.workspaceId, id.path, binding);
  const config = binding.config as unknown as SourceConfig;
  if (connector === "sqlserver") {
    const sqlserver = config as SqlServerSourceConfig;
    const { signIn } = sqlserver;
    let served: ServedSqlServerSignIn;
    let short = false;
    if (signIn.kind === "entra-secret" || signIn.kind === "entra-certificate") {
      // The token alone: the secret or certificate never leaves the control plane (§3).
      const token = await entraToken(
        { id: binding.id, stamp: binding.updated_at.toISOString() },
        signIn,
        () => readSourcePassword(kernel, db, id, binding),
        needMs,
      );
      served = {
        kind: "entra-token",
        token: token.token,
        expiresAt: new Date(token.expiresAt).toISOString(),
      };
      short = token.short;
    } else if (signIn.kind === "azure-identity") {
      // Nothing is stored: the worker signs in as its own host's identity (§6).
      served = {
        kind: "azure-identity",
        ...(signIn.clientId ? { clientId: signIn.clientId } : {}),
      };
    } else {
      const password = await readSourcePassword(kernel, db, id, binding);
      served = { kind: "sql-login", user: signIn.user, ...(password ? { password } : {}) };
    }
    return {
      source: {
        connector,
        host: sqlserver.host,
        port: config.port ?? sourceConnector(connector).defaultPort,
        database: sqlserver.database,
        schema: sourceSchema(connector, sqlserver),
        tls: sqlserver.tls ?? "verify",
        signIn: served,
      },
      short,
    };
  }
  const source = await servedOther(kernel, db, id, binding, connector, config);
  return { source, short: false };
}

/** A Postgres or MySQL source, served with its password. */
async function servedOther(
  kernel: Kernel,
  db: Db | Trx,
  id: { tenantId: string; workspaceId: string; path: string },
  binding: { id: string; credential: Buffer | null },
  connector: SourceConnectorName,
  config: SourceConfig,
): Promise<ServedSource> {
  const password = await readSourcePassword(kernel, db, id, binding);
  const secret = password ? { password } : {};
  const port = config.port ?? sourceConnector(connector).defaultPort;
  if (connector === "mysql") {
    const mysql = config as MysqlSourceConfig;
    return {
      connector,
      host: mysql.host,
      port,
      database: mysql.database,
      user: mysql.user,
      tls: mysql.tls ?? "verify",
      ...secret,
    };
  }
  const postgres = config as PostgresSourceConfig;
  return {
    connector: "postgres",
    host: postgres.host,
    port,
    database: postgres.database,
    user: postgres.user,
    schema: postgres.schema ?? "public",
    ssl: postgres.ssl === true,
    ...secret,
  };
}

/**
 * Where a tenant's bound sources are, for the worker host to open to that tenant's worker alone,
 * inside `WORKER_SOURCE_ALLOW` (decision 0018 §4). Each host and port once. A binding stores its
 * port (decision 0023 §1); one stored before 0.12 without it is Postgres's 5432.
 */
export async function sourceReach(
  db: Db | Trx,
  tenantId: string,
  /** The leased worker's pool: only the sources it reads are opened to it (decision 0024 §8). */
  pool: string | null,
): Promise<{ host: string; port: number }[]> {
  // A source's pool is its binding's, else its definition's `worker:`, else the default pool, as
  // `poolOf` reads it. Of either reach: an extract of a source the instance reaches is read by a
  // worker of its pool too.
  const rows = await sql<{ host: string; port: number }>`
    select distinct lower(b.config->>'host') as host,
      coalesce((b.config->>'port')::int, 5432) as port
    from data_source_binding b
    left join resource r
      on r.workspace_id = b.workspace_id and r.kind = 'data_source' and r.path = b.path
    where b.tenant_id = ${tenantId} and b.config->>'host' is not null
      and coalesce(b.pool, r.body->>'worker') is not distinct from ${pool}
    order by 1, 2
    limit 200
  `.execute(db);
  return rows.rows;
}

/**
 * The words for reaching a source only workers reach from the control plane (decision 0024 §1):
 * nothing on the control plane opens it.
 */
export const reachedByWorkersWords = (path: string, pool: string | null) =>
  `"${path}" is reached only through a worker of ${pool ? `the "${pool}" pool` : "the default pool"}: Volvel does not connect to it itself.`;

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
  // Never opened here: no pool, no `select 1`, no catalog (decision 0024 §1). Its reads are
  // tasks on a worker of its pool.
  if (binding.reach === "workers") {
    const declared = await db
      .selectFrom("resource")
      .select(sql<string | null>`body->>'worker'`.as("pool"))
      .where("workspace_id", "=", workspaceId)
      .where("kind", "=", "data_source")
      .where("path", "=", path)
      .executeTakeFirst();
    throw new HttpError(
      409,
      "source_reached_by_workers",
      reachedByWorkersWords(path, binding.pool ?? declared?.pool ?? null),
    );
  }
  const connector = await usableBinding(db, workspaceId, path, binding);
  // Never a connection of one engine to another's address: a kind this version has no dialect
  // for is refused, with the code the row layer refuses it with (`source_unsupported`).
  try {
    dialectOf({ connector });
  } catch {
    throw new HttpError(
      409,
      "source_unsupported",
      `This version of Volvel does not read ${sourceConnectorTitle(connector)} data sources. "${path}" is set up, and is read once the instance is updated to a version that reads ${sourceConnectorTitle(connector)}.`,
    );
  }
  const stamp = binding.updated_at.toISOString();
  const open = pools.get(binding.id);
  if (open?.stamp === stamp) return { db: open.db, schema: open.schema, connector };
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
  const config = binding.config as unknown as SourceConfig;
  // A host written as an address is never looked up, so it is checked here too.
  await checkHost(config.host);
  const port = config.port ?? sourceConnector(connector).defaultPort;
  const schema = sourceSchema(connector, config);
  let connection: AnyDb;
  if (connector === "sqlserver") {
    const sqlserver = config as SqlServerSourceConfig;
    const { signIn } = sqlserver;
    // The worker's Azure identity is a worker's alone: the instance never signs in as its own,
    // shared by every tenant (decision 0025 §6). Such a binding is reached only by workers.
    if (signIn.kind === "azure-identity")
      throw new HttpError(409, "source_reached_by_workers", reachedByWorkersWords(path, null));
    // Loaded only by an instance that reads a SQL Server: `tedious` takes 39 MB.
    const { openExternalSqlServer } = await import("@volvel/db/external-sqlserver");
    const held = { id: binding.id, stamp };
    connection = openExternalSqlServer({
      host: sqlserver.host,
      port,
      database: sqlserver.database,
      signIn:
        signIn.kind === "sql-login"
          ? { kind: "sql-login", user: signIn.user, password }
          : {
              kind: "entra-token",
              // Asked for as each connection is made; the one held while it lasts (§3).
              token: async () =>
                (await entraToken(held, signIn, async () => password ?? null)).token,
            },
      tls: sqlserver.tls ?? "verify",
      // A host a tenant gave: reached only through the egress guard.
      connector: checkedConnector({ host: sqlserver.host, port }, egressCheck),
    });
  } else if (connector === "mysql") {
    connection = openExternalMysql({
      host: config.host,
      port,
      database: config.database,
      user: (config as MysqlSourceConfig).user,
      password,
      tls: (config as MysqlSourceConfig).tls ?? "verify",
      stream: () => checkedConnect({ host: config.host, port }, egressCheck),
      readJson: readJsonValue,
    });
  } else {
    connection = openExternalPostgres({
      host: config.host,
      port,
      database: config.database,
      user: (config as PostgresSourceConfig).user,
      password,
      ssl: (config as PostgresSourceConfig).ssl,
      stream: checkedSocket(egressCheck),
      readJson: readJsonValue,
      real: float32Text,
    });
  }
  engines.set(connection, connector);
  pools.set(binding.id, { stamp, db: connection, schema });
  return { db: connection, schema, connector };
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
  /** `gone`: whoever asked went away, so a read no worker has taken yet is not asked of one. */
  options: { gone?: () => boolean } = {},
): Promise<T> {
  let connector: SourceConnectorName = "postgres";
  let throughWorkers = false;
  try {
    let source: Awaited<ReturnType<typeof openSource>>;
    try {
      source = await openSource(kernel, db, at.tenantId, at.workspaceId, path);
    } catch (error) {
      if (!(error instanceof HttpError && error.problemCode === "source_reached_by_workers")) {
        throw error;
      }
      // Only workers reach it (decision 0024): the same reads, each a task of its pool.
      const { openThroughWorkers } = await import("./source-worker-rows.js");
      source = await openThroughWorkers(kernel, at, path, options);
      throughWorkers = true;
    }
    connector = source.connector;
    return await run(source);
  } catch (error) {
    // The engine's refusals in the row layer's words, read by the engine's own dialect.
    const said = sourceFailure(path, translate(error, undefined, dialectOf({ connector })));
    // A worker's answer that is none of those is still the source's, never the instance's fault.
    if (throughWorkers && !(said instanceof HttpError)) {
      throw new HttpError(
        502,
        "source_refused",
        `The data source "${path}" would not read this: ${(said as Error).message ?? String(said)}`,
      );
    }
    throw said;
  }
}

/** The tables of each source read through a worker, as a worker last described them (decision 0024 §5). */
const describedBy = new WeakMap<object, () => Promise<RowTarget[]>>();

/** Says where the tables of a database read through a worker come from: never a catalog query. */
export function tablesFrom(db: AnyDb, tables: () => Promise<RowTarget[]>) {
  describedBy.set(db, tables);
}

export async function closeSource(bindingId: string) {
  const open = pools.get(bindingId);
  pools.delete(bindingId);
  // A token asked for with what the binding held is not used for what it holds now.
  forgetEntraToken(bindingId);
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

/**
 * A source's column as the one type map shows it (decision 0018 §6): its type, how its value is
 * read, and whether a person may write it. A value is written as the text the platform's type
 * gives it, so only a type whose text Postgres takes back as it is may be written: one taken as it
 * is, a time without a time zone (written in UTC, as it is read), a `citext` and an enum.
 */
export function sourceColumnMeta(column: PostgresType): {
  type: string;
  conversion?: SourceConversion;
  writable: boolean;
} {
  const answer = sourceColumnType(column);
  if (answer.type === null) return { type: column.type, writable: false };
  const writable =
    answer.conversion === undefined ||
    answer.conversion === "zone" ||
    (answer.conversion === "text" && (answer.note === "case" || column.typtype === "e"));
  return {
    type: answer.type,
    ...(answer.conversion ? { conversion: answer.conversion } : {}),
    writable,
  };
}

interface SourceColumn {
  table_name: string;
  column_name: string;
  type: string;
  typtype: string;
  category: string;
  domain: string | null;
  not_null: boolean;
  has_default: boolean;
}

/**
 * The tables of a source's schema, as the platform can read and write them, in the dialect of the
 * database the pool is to (decision 0023 §8): every caller gets a table it reads the same way.
 */
export async function sourceTables(db: AnyDb, schema: string): Promise<RowTarget[]> {
  const described = describedBy.get(db);
  if (described) return described();
  if (engines.get(db) === "mysql") return mysqlSourceTables(db, schema);
  if (engines.get(db) === "sqlserver") return sqlserverTables(db, schema);
  // From the catalog, with a domain read as its base type: `information_schema.data_type` says
  // `USER-DEFINED` for a citext and an enum alike, which the one type map tells apart. Only the
  // tables the source's user may touch, as information_schema would show them.
  const columns = await sql<SourceColumn>`
    select c.relname as table_name, a.attname as column_name,
      coalesce(bt.typname, t.typname)::text as type,
      coalesce(bt.typtype, t.typtype)::text as typtype,
      coalesce(bt.typcategory, t.typcategory)::text as category,
      case when t.typtype = 'd' then t.typname::text end as domain,
      a.attnotnull as not_null,
      (a.atthasdef or a.attidentity <> '' or a.attgenerated <> '') as has_default
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    join pg_catalog.pg_type t on t.oid = a.atttypid
    left join pg_catalog.pg_type bt on t.typtype = 'd' and bt.oid = t.typbasetype
    where n.nspname = ${schema} and c.relkind in ('r', 'p')
      and has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
    order by c.relname, a.attnum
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
      connector: "postgres" as const,
      columns: columns.rows
        .filter((column) => column.table_name === name)
        .map(
          (column): ColumnMeta => ({
            name: column.column_name,
            physicalName: column.column_name,
            ...sourceColumnMeta({
              type: column.type,
              typtype: column.typtype,
              category: column.category,
              domain: column.domain ?? undefined,
            }),
            required: column.not_null,
            hasDefault: column.has_default,
          }),
        ),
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

/**
 * The binding's config checked against the schema of the connector it is for (decision 0023 §2):
 * MySQL has no `schema`, SQL Server signs in with `signIn`, each has its own TLS setting.
 */
export function sourceConfigIssues(connector: SourceConnectorName, config: unknown, prefix = "") {
  return validateJson(sourceConnector(connector).configSchema, config, prefix, true);
}

/** What a source's catalog says of a table beyond its columns (#672). */
export interface TableCounts {
  /** About how many rows it holds, as the catalog says, or null when it has no figure. */
  rows: number | null;
  /** Its time columns, by name: their type as the source names it, and whether the engine sets them on every change. */
  times: Map<string, { sourceType: string; onUpdate: boolean }>;
}

/**
 * About how many rows each table of a source's schema holds, and its time columns, from the
 * engine's catalog and never a `count(*)` (#672): Postgres's `reltuples` (-1, never analyzed, is
 * no figure), MySQL's `TABLE_ROWS` with its `ON UPDATE` columns, SQL Server's partition statistics
 * where the login may read them, else `sys.partitions`. Asked only by the list of a source's
 * tables, never by a read of its rows.
 */
export async function sourceTableCounts(
  db: AnyDb,
  schema: string,
): Promise<Map<string, TableCounts>> {
  const found = new Map<string, TableCounts>();
  // Read through a worker: its catalog is never asked here (decision 0024); its counts are the
  // worker's own, kept with its description.
  if (describedBy.has(db)) return found;
  const at = (table: string) => {
    let one = found.get(table);
    if (!one) {
      one = { rows: null, times: new Map() };
      found.set(table, one);
    }
    return one;
  };
  const engine = engines.get(db) ?? "postgres";
  if (engine === "mysql") {
    const counts = await sql<{ table_name: string; table_rows: number | string | null }>`
      select t.table_name as table_name, t.table_rows as table_rows
      from information_schema.tables t
      where t.table_schema = ${schema} and t.table_type = 'BASE TABLE'
    `.execute(db);
    for (const row of counts.rows) {
      at(row.table_name).rows = row.table_rows === null ? null : Number(row.table_rows);
    }
    const times = await sql<{
      table_name: string;
      column_name: string;
      column_type: string;
      on_update: string | number;
    }>`
      select c.table_name as table_name, c.column_name as column_name,
        lower(c.column_type) as column_type, c.extra like '%on update%' as on_update
      from information_schema.columns c
      where c.table_schema = ${schema} and lower(c.data_type) in ('datetime', 'timestamp')
    `.execute(db);
    for (const row of times.rows) {
      at(row.table_name).times.set(row.column_name, {
        sourceType: row.column_type,
        onUpdate: String(row.on_update) === "1",
      });
    }
    return found;
  }
  if (engine === "sqlserver") {
    const counts = await sql<{ table_name: string; rows: number | string | null }>`
      if has_perms_by_name(db_name(), 'DATABASE', 'VIEW DATABASE STATE') = 1
        select o.name as table_name, sum(p.row_count) as rows
        from sys.dm_db_partition_stats p
        join sys.objects o on o.object_id = p.object_id
        join sys.schemas s on s.schema_id = o.schema_id
        where s.name = ${schema} and o.type = 'U' and p.index_id in (0, 1)
        group by o.name
      else
        select o.name as table_name, sum(p.rows) as rows
        from sys.partitions p
        join sys.objects o on o.object_id = p.object_id
        join sys.schemas s on s.schema_id = o.schema_id
        where s.name = ${schema} and o.type = 'U' and p.index_id in (0, 1)
        group by o.name
    `.execute(db);
    for (const row of counts.rows) {
      at(row.table_name).rows = row.rows === null ? null : Number(row.rows);
    }
    const times = await sql<{ table_name: string; column_name: string; type: string }>`
      select o.name as table_name, c.name as column_name, type_name(c.system_type_id) as type
      from sys.objects o
      join sys.schemas s on s.schema_id = o.schema_id
      join sys.columns c on c.object_id = o.object_id
      where s.name = ${schema} and o.type in ('U', 'V') and o.is_ms_shipped = 0
        and type_name(c.system_type_id) in ('datetime', 'datetime2', 'smalldatetime', 'datetimeoffset')
    `.execute(db);
    for (const row of times.rows) {
      at(row.table_name).times.set(row.column_name, { sourceType: row.type, onUpdate: false });
    }
    return found;
  }
  // -1 is "never analyzed", as is a 0 no analysis has given (before Postgres 14).
  const counts = await sql<{ table_name: string; rows: number | null }>`
    select c.relname as table_name,
      case when c.reltuples < 0 then null
        when c.reltuples = 0 and coalesce(s.last_analyze, s.last_autoanalyze) is null then null
        else c.reltuples::float8 end as rows
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    left join pg_catalog.pg_stat_all_tables s on s.relid = c.oid
    where n.nspname = ${schema} and c.relkind in ('r', 'p')
  `.execute(db);
  for (const row of counts.rows) at(row.table_name).rows = row.rows;
  const times = await sql<{ table_name: string; column_name: string; shown: string }>`
    select c.relname as table_name, a.attname as column_name,
      format_type(a.atttypid, a.atttypmod) as shown
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    join pg_catalog.pg_type t on t.oid = a.atttypid
    left join pg_catalog.pg_type bt on t.typtype = 'd' and bt.oid = t.typbasetype
    where n.nspname = ${schema} and c.relkind in ('r', 'p')
      and coalesce(bt.typname, t.typname) in ('timestamp', 'timestamptz')
  `.execute(db);
  for (const row of times.rows) {
    at(row.table_name).times.set(row.column_name, { sourceType: row.shown, onUpdate: false });
  }
  return found;
}

/** A source table's copy facts, from the table as the row layer reads it and its catalog's counts (#672). */
export function sourceCopyFacts(table: RowTarget, counts: TableCounts | undefined): CopyFacts {
  return copyFacts({
    key: table.key,
    rows: counts?.rows ?? null,
    columns: table.columns.flatMap((column) => {
      const time = counts?.times.get(column.physicalName);
      return time
        ? [
            {
              name: column.physicalName,
              sourceType: time.sourceType,
              type: column.type as SourceColumnType,
              zone: column.conversion === "zone",
              nullable: !column.required,
              onUpdate: time.onUpdate,
            },
          ]
        : [];
    }),
  });
}
