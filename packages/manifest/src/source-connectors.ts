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

/**
 * How Volvel signs in to a SQL Server (decision 0025 §1): a SQL login; a Microsoft Entra service
 * principal, by a client secret or by a certificate; or the worker's own Azure identity, on a
 * binding only workers reach. None of it is secret: the one secret (a password, a client secret,
 * or a certificate with its key) is the binding's sealed credential.
 */
export type SqlServerSignIn =
  | { kind: "sql-login"; user: string }
  | { kind: "entra-secret"; tenantId: string; clientId: string }
  | {
      kind: "entra-certificate";
      tenantId: string;
      clientId: string;
      /** The certificate's SHA-256 thumbprint, in hex: read from it when it is given, never typed. */
      thumbprint?: string;
      /** When the certificate runs out (ISO 8601): read from it when it is given. */
      notAfter?: string;
    }
  | { kind: "azure-identity"; clientId?: string };

export type SqlServerSignInKind = SqlServerSignIn["kind"];

/** The ways a SQL Server is signed in to, in the order they are offered. */
export const SQLSERVER_SIGN_INS: readonly SqlServerSignInKind[] = [
  "sql-login",
  "entra-secret",
  "entra-certificate",
  "azure-identity",
];

/** Each way of signing in, as people read it. */
export const SQLSERVER_SIGN_IN_TITLES: Readonly<Record<SqlServerSignInKind, string>> = {
  "sql-login": "SQL login",
  "entra-secret": "Microsoft Entra service principal, with a client secret",
  "entra-certificate": "Microsoft Entra service principal, with a certificate",
  "azure-identity": "The worker's Azure identity",
};

/** Whether a sign-in is Microsoft Entra ID's: a token signs in, never a password. */
export const isEntraSignIn = (kind: unknown): boolean =>
  kind === "entra-secret" || kind === "entra-certificate" || kind === "azure-identity";

/** What a binding's sign-in keeps sealed, as people read it: a password, a client secret or a certificate. */
export function signInSecretName(signIn: { kind: string } | undefined): string {
  if (signIn?.kind === "entra-secret") return "client secret";
  if (signIn?.kind === "entra-certificate") return "certificate";
  return "password";
}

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
  /** Who signs in: the user, or an Entra sign-in's client ID. */
  user: string;
  tls: SourceTls;
  /**
   * How it signs in, where a connector takes more than one way (SQL Server), with the Entra
   * tenant it signs in to: a secret given for one tenant is never sent to another.
   */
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

/**
 * A source's host: a host name (letters, digits, `-`, `_` and dots), an IPv4 address, or an IPv6
 * address, in brackets or not. Never a path: a database driver reads a host that starts with `/`
 * as a Unix socket on the machine that connects, which is not a place a tenant may send it.
 */
export const SOURCE_HOST_PATTERN =
  "^(?:[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?\\.?|\\[?[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\\]?)$";

const SOURCE_HOST = new RegExp(SOURCE_HOST_PATTERN);

/** Whether `host` is a host name or an address a source can be reached at over TCP. */
export function isSourceHost(host: unknown): host is string {
  return typeof host === "string" && host.length <= 255 && SOURCE_HOST.test(host);
}

const host = {
  type: "string",
  minLength: 1,
  maxLength: 255,
  pattern: SOURCE_HOST_PATTERN,
};
const port = { type: "integer", minimum: 1, maximum: 65535 };
const identifier = (maxLength: number) => ({
  type: "string",
  pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
  maxLength,
});
/** A GUID, as Entra writes an application's or a tenant's ID. */
const GUID = "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}";
const clientId = {
  type: "string",
  pattern: `^${GUID}$`,
  description: "The application's (client) ID, a GUID.",
};
const tenantId = {
  type: "string",
  // A GUID, or the tenant's domain (contoso.onmicrosoft.com): it is part of the token's address.
  pattern: `^(${GUID}|([A-Za-z0-9][A-Za-z0-9-]{0,62}\\.)+[A-Za-z]{2,63})$`,
  maxLength: 253,
  description: "The Microsoft Entra tenant's (directory) ID, or its domain.",
};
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
        oneOf: [
          {
            type: "object",
            properties: {
              kind: { const: "sql-login" },
              user: { type: "string", minLength: 1, maxLength: 128 },
            },
            required: ["kind", "user"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: { kind: { const: "entra-secret" }, tenantId, clientId },
            required: ["kind", "tenantId", "clientId"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              kind: { const: "entra-certificate" },
              tenantId,
              clientId,
              // Read from the certificate when it is given: what is sent here is not kept.
              thumbprint: { type: "string", maxLength: 128 },
              notAfter: { type: "string", maxLength: 40 },
            },
            required: ["kind", "tenantId", "clientId"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              kind: { const: "azure-identity" },
              clientId: {
                ...clientId,
                description:
                  "The client ID of a user-assigned identity. Left out: the host's system-assigned identity.",
              },
            },
            required: ["kind"],
            additionalProperties: false,
          },
        ],
      },
      tls,
    },
    required: ["host", "database", "signIn"],
    additionalProperties: false,
  },
  tls: ["encrypt", "verify"],
  signIns: SQLSERVER_SIGN_INS,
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

/**
 * What a source Volvel only reads says of itself (MySQL and SQL Server): a refused write, its
 * table's page and the console's binding form say the same words.
 */
export const sourceReadOnlyWords = (name: unknown): string =>
  `Volvel reads ${sourceConnectorTitle(name)} sources and does not write to them.`;

/**
 * Who a binding signs in as, whichever connector it is for: the user, an Entra sign-in's client
 * ID, or the worker's own Azure identity.
 */
export function sourceUser(config: SourceConfig): string {
  if (!("signIn" in config)) return config.user;
  const signIn = config.signIn;
  if (signIn.kind === "sql-login") return signIn.user;
  if (signIn.kind === "azure-identity")
    return signIn.clientId
      ? `the worker's Azure identity ${signIn.clientId}`
      : "the worker's Azure identity";
  return signIn.clientId;
}

/** The part of a sign-in that says where its secret may go: its kind, and an Entra tenant. */
function signInIdentity(signIn: SqlServerSignIn): string {
  if (signIn.kind === "entra-secret" || signIn.kind === "entra-certificate")
    return `${signIn.kind}:${signIn.tenantId.toLowerCase()}`;
  return signIn.kind;
}

/** Who signs in, compared: a SQL login's user as it is, an Entra client ID in any case. */
function signInUser(config: SourceConfig): string {
  if (!("signIn" in config) || config.signIn.kind === "sql-login") return sourceUser(config);
  return (config.signIn.clientId ?? "").toLowerCase();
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
    user: signInUser(config),
    tls: sourceTls(connector, config),
    ...("signIn" in config ? { signIn: signInIdentity(config.signIn) } : {}),
  };
}

/**
 * Whether a stored password would reach somewhere other than where it was given: another kind of
 * database, host, port, user or way of signing in, another Entra tenant or client, or a connection
 * protected less than before (decision D10, decision 0025 §2). It is then dropped, unless it is
 * given again.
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
