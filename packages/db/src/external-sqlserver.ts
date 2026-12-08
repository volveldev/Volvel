import { type LookupFunction, connect as netConnect, type Socket } from "node:net";
import { Kysely, MssqlDialect } from "kysely";
import * as tarn from "tarn";
import * as tedious from "tedious";

/**
 * A SQL Server a workspace has bound, opened by the control plane (decision 0023 §4): Kysely's own
 * `MssqlDialect`, on `tedious` with `tarn`'s pool. Its own subpath, `@volvel/db/external-sqlserver`,
 * so that `tedious` (169 ms and 39 MB to load) is loaded only by an instance that reads one.
 */
export interface ExternalSqlServer {
  host: string;
  port: number;
  database: string;
  /** How it signs in (decision 0025): a SQL login in 0.12; Entra ID's kinds are added by #592. */
  signIn: { kind: "sql-login"; user: string; password?: string | undefined };
  /** `verify` checks the server's certificate; `encrypt` encrypts without checking it. */
  tls: "verify" | "encrypt";
  /**
   * Resolves the host when a connection is made. A lookup that refuses an address stops the
   * connection to it: the address checked is the one used.
   */
  lookup?: LookupFunction | undefined;
  /** Who the connection says it is, as the server lists its sessions. */
  appName?: string;
}

/** A statement is cut off after this, as a Postgres source's `statement_timeout` is. */
export const SQLSERVER_STATEMENT_MS = 15_000;

/**
 * A `tedious` error, with the server's first number kept: a refused sign-in carries only its last
 * (`18456`), and the first says why (`4060`, no such database).
 */
export function withServerNumber(error: Error, numbers: number[]): Error {
  const first = numbers.find((one) => one !== 18456) ?? numbers[0];
  if (first !== undefined && (error as { number?: unknown }).number === undefined) {
    Object.assign(error, { number: first });
  }
  return error;
}

/** A `tedious` connection to the source, not yet connected. */
export function sqlserverConnection(config: ExternalSqlServer, requestTimeout: number) {
  const { lookup } = config;
  const connection = new tedious.Connection({
    server: config.host,
    authentication: {
      type: "default",
      options: {
        userName: config.signIn.user,
        ...(config.signIn.password !== undefined ? { password: config.signIn.password } : {}),
      },
    },
    options: {
      port: config.port,
      database: config.database,
      // Always encrypted (decision 0023 §2): only the check of the certificate is a choice.
      encrypt: true,
      trustServerCertificate: config.tls === "encrypt",
      appName: config.appName ?? "volvel",
      connectTimeout: 5_000,
      requestTimeout,
      // Times as UTC, and no debug output: its payload debug prints the login (decision 0025 §5).
      useUTC: true,
      ...(lookup
        ? {
            // The socket is made here, so the guard's lookup decides where it goes. `tedious` passes
            // where to connect (a redirect may name another host), which its types leave out.
            connector: ((options?: { host: string; port: number; localAddress?: string }) =>
              new Promise<Socket>((resolve, reject) => {
                const socket = netConnect({
                  ...(options ?? { host: config.host, port: config.port }),
                  lookup,
                });
                socket.once("connect", () => {
                  socket.removeAllListeners("error");
                  resolve(socket);
                });
                socket.once("error", reject);
              })) as () => Promise<Socket>,
          }
        : {}),
    },
  });
  return connection;
}

/**
 * Opens a small pool to a SQL Server that is not the platform's own. Statements are cut off after
 * fifteen seconds, and a server that does not answer in five is given up on.
 */
// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
export function openExternalSqlServer(config: ExternalSqlServer): Kysely<any> {
  return new Kysely({
    dialect: new MssqlDialect({
      tarn: {
        ...tarn,
        options: {
          min: 0,
          max: 4,
          idleTimeoutMillis: 30_000,
          // A login refused is said at once, not tried again until the wait runs out.
          propagateCreateError: true,
        },
      },
      tedious: {
        ...tedious,
        connectionFactory: () => {
          // Kysely connects it. The server's first number is kept on a refused sign-in.
          const connection = sqlserverConnection(config, SQLSERVER_STATEMENT_MS);
          const numbers: number[] = [];
          connection.on("errorMessage", (message) => numbers.push(message.number));
          const connect = connection.connect.bind(connection);
          connection.connect = (callback?: (error?: Error) => void) =>
            connect((error?: Error) =>
              callback?.(error ? withServerNumber(error, numbers) : error),
            );
          return connection;
        },
      },
    }),
  });
}
