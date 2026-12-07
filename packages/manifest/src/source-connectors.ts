/**
 * The kinds of database a data source can be (decision 0023 §1): one description each, and the
 * only place the list lives. The `data_source` kind's `connector`, the SDK's type, the binding's
 * check, the source a worker is served and the console all read it from here. The set is the
 * platform's, closed: a tenant does not add one.
 *
 * In YAML and the SDK the field is `connector:`. In code it is a *source connector*, never the
 * `connector` kind, which is an adapter a connection uses.
 *
 * It imports nothing, so a worker's task loads it without the package's index
 * (`@volvel/manifest/source-connectors`).
 */

/** The kinds of database a data source can be. */
export const SOURCE_CONNECTOR_NAMES = ["postgres", "mysql", "sqlserver"] as const;

export type SourceConnectorName = (typeof SOURCE_CONNECTOR_NAMES)[number];

/**
 * How a connection to a source is protected, from the weakest to the strongest: a change to a
 * weaker one drops a stored password. `off`: not encrypted; `encrypt`: encrypted, the server's
 * certificate not checked; `verify`: encrypted, the certificate checked.
 */
export const SOURCE_TLS_LEVELS = ["off", "encrypt", "verify"] as const;

export type SourceTls = (typeof SOURCE_TLS_LEVELS)[number];

/** A PostgreSQL binding's config, as 0.11 had it. */
export interface PostgresSourceConfig {
  host: string;
  port?: number;
  database: string;
  user: string;
  /** The schema whose tables are offered. Default `public`. */
  schema?: string;
  /** Encrypt, and check the server's certificate. */
  ssl?: boolean;
}

/** A MySQL binding's config. The database is the schema: there is no `schema`. Never plain. */
export interface MysqlSourceConfig {
  host: string;
  port?: number;
  database: string;
  user: string;
  /** `verify` (the default) checks the server's certificate; `encrypt` does not. */
  tls?: "verify" | "encrypt";
}

/** How Volvel signs in to a SQL Server (decision 0025). 0.12 adds Entra ID's kinds. */
export type SqlServerSignIn = { kind: "sql-login"; user: string };

/** A SQL Server binding's config. No instance name: the instance's port is given (decision 0023 §2). */
export interface SqlServerSourceConfig {
  host: string;
  port?: number;
  database: string;
  /** The schema whose tables are offered. Default `dbo`. */
  schema?: string;
  signIn: SqlServerSignIn;
  /** `verify` (the default) checks the server's certificate; `encrypt` does not. */
  tls?: "verify" | "encrypt";
}

export type SourceConfig = PostgresSourceConfig | MysqlSourceConfig | SqlServerSourceConfig;

/** Where a stored password goes: compared to decide whether it is dropped (decision D10). */
export interface SourceIdentity {
  connector: SourceConnectorName;
  host: string;
  port: number;
  user: string;
  tls: SourceTls;
  /** How it signs in, where a connector takes more than one way (SQL Server). */
  signIn?: string;
}

export interface SourceConnector {
  name: SourceConnectorName;
  /** As people read it. */
  title: string;
  defaultPort: number;
  /** The schema whose tables are offered when the binding names none; null where the database is the schema. */
  defaultSchema: string | null;
  /** The binding's config, as JSON Schema: checked by the route, the assistant and the console. */
  configSchema: object;
  /** The protections it takes, from the weakest. */
  tls: readonly SourceTls[];
  /** The ways it signs in. */
  signIns: readonly string[];
  /** The versions Volvel reads, for the words that say so. */
  versions: string;
}

const host = { type: "string", minLength: 1, maxLength: 255 };
const port = { type: "integer", minimum: 1, maximum: 65535 };
const identifier = (maxLength: number) => ({
  type: "string",
  pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
  maxLength,
});
const tls = {
  enum: ["verify", "encrypt"],
  description:
    "`verify` (the default): encrypted, and the server's certificate is checked. `encrypt`: encrypted, the certificate not checked.",
};

const postgres: SourceConnector = {
  name: "postgres",
  title: "PostgreSQL",
  defaultPort: 5432,
  defaultSchema: "public",
  configSchema: {
    type: "object",
    properties: {
      host,
      port,
      database: { type: "string", minLength: 1, maxLength: 63 },
      user: { type: "string", minLength: 1, maxLength: 63 },
      schema: identifier(63),
      ssl: { type: "boolean" },
    },
    required: ["host", "database", "user"],
    additionalProperties: false,
  },
  tls: ["off", "verify"],
  signIns: ["password"],
  versions: "PostgreSQL",
};

const mysql: SourceConnector = {
  name: "mysql",
  title: "MySQL",
  defaultPort: 3306,
  defaultSchema: null,
  configSchema: {
    type: "object",
    properties: {
      host,
      port,
      database: { type: "string", minLength: 1, maxLength: 64 },
      user: { type: "string", minLength: 1, maxLength: 32 },
      tls,
    },
    required: ["host", "database", "user"],
    additionalProperties: false,
  },
  tls: ["encrypt", "verify"],
  signIns: ["password"],
  versions: "MySQL 8.4 and later",
};

const sqlserver: SourceConnector = {
  name: "sqlserver",
  title: "SQL Server",
  defaultPort: 1433,
  defaultSchema: "dbo",
  configSchema: {
    type: "object",
    properties: {
      host,
      port,
      database: { type: "string", minLength: 1, maxLength: 128 },
      schema: identifier(128),
      signIn: {
        type: "object",
        properties: {
          kind: { const: "sql-login" },
          user: { type: "string", minLength: 1, maxLength: 128 },
        },
        required: ["kind", "user"],
        additionalProperties: false,
      },
      tls,
    },
    required: ["host", "database", "signIn"],
    additionalProperties: false,
  },
  tls: ["encrypt", "verify"],
  signIns: ["sql-login"],
  versions: "SQL Server 2017 and later",
};

/** Every source connector, by name. */
export const SOURCE_CONNECTORS: Readonly<Record<SourceConnectorName, SourceConnector>> = {
  postgres,
  mysql,
  sqlserver,
};

export const isSourceConnectorName = (name: unknown): name is SourceConnectorName =>
  typeof name === "string" && (SOURCE_CONNECTOR_NAMES as readonly string[]).includes(name);

/** The description of `name`; a definition from before 0.12 that names none is Postgres. */
export const sourceConnector = (name: unknown): SourceConnector =>
  isSourceConnectorName(name) ? SOURCE_CONNECTORS[name] : postgres;

/** "PostgreSQL", "MySQL" or "SQL Server"; the name itself for one Volvel does not know. */
export const sourceConnectorTitle = (name: unknown): string =>
  isSourceConnectorName(name) ? SOURCE_CONNECTORS[name].title : String(name);

/** The user a binding signs in as, whichever connector it is for. */
export function sourceUser(config: SourceConfig): string {
  return "signIn" in config ? config.signIn.user : config.user;
}

/** The schema whose tables are offered: the binding's, else the connector's; MySQL's database. */
export function sourceSchema(connector: SourceConnectorName, config: SourceConfig): string {
  if (connector === "mysql") return config.database;
  return (
    ("schema" in config ? config.schema : undefined) ??
    sourceConnector(connector).defaultSchema ??
    config.database
  );
}

/** How the binding protects its connection, in the one scale of `SOURCE_TLS_LEVELS`. */
export function sourceTls(connector: SourceConnectorName, config: SourceConfig): SourceTls {
  if (connector === "postgres")
    return (config as PostgresSourceConfig).ssl === true ? "verify" : "off";
  return (config as MysqlSourceConfig | SqlServerSourceConfig).tls ?? "verify";
}

/** The config as it is stored: with its port written out, so nothing reads it with a default. */
export function filledSourceConfig<T extends SourceConfig>(
  connector: SourceConnectorName,
  config: T,
): T & { port: number } {
  return { ...config, port: config.port ?? sourceConnector(connector).defaultPort };
}

/** Where a stored password goes, for a binding of `connector` (decision 0023 §1). */
export function sourceIdentity(
  connector: SourceConnectorName,
  config: SourceConfig,
): SourceIdentity {
  return {
    connector,
    host: config.host.toLowerCase(),
    port: config.port ?? sourceConnector(connector).defaultPort,
    user: sourceUser(config),
    tls: sourceTls(connector, config),
    ...("signIn" in config ? { signIn: config.signIn.kind } : {}),
  };
}

/**
 * Whether a stored password would reach somewhere other than where it was given: another kind of
 * database, host, port, user or way of signing in, or a connection protected less than before
 * (decision D10). It is then dropped, unless it is given again.
 */
export function sourcePointsElsewhere(
  was: { connector: SourceConnectorName; config: SourceConfig },
  now: { connector: SourceConnectorName; config: SourceConfig },
): boolean {
  const before = sourceIdentity(was.connector, was.config);
  const after = sourceIdentity(now.connector, now.config);
  return (
    before.connector !== after.connector ||
    before.host !== after.host ||
    before.port !== after.port ||
    before.user !== after.user ||
    before.signIn !== after.signIn ||
    SOURCE_TLS_LEVELS.indexOf(after.tls) < SOURCE_TLS_LEVELS.indexOf(before.tls)
  );
}
