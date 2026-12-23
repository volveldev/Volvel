import type { Socket } from "node:net";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { type JsonReader, typesWith } from "./json-types.js";
import { surviveLostConnections } from "./lost-connection.js";

export interface ExternalPostgres {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string | undefined;
  /** Connect over TLS and check the server's certificate. */
  ssl?: boolean | undefined;
  /**
   * Makes each connection's socket. The caller's maker judges every address the connection uses,
   * when it is made, so the address checked is the one used; with it, the connection is only ever
   * TCP, never a Unix socket.
   */
  stream?: (() => Socket) | undefined;
  /** Reads the JSON in rows. Default: `JSON.parse`. */
  readJson?: JsonReader | undefined;
}

/**
 * Opens a small pool to a database that is not the platform's own: an
 * external data source a workspace has bound. Statements are cut off after
 * fifteen seconds, and a server that does not answer in five is given up on.
 */
// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
export function openExternalPostgres(config: ExternalPostgres): Kysely<any> {
  const pool = new pg.Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.ssl ? { rejectUnauthorized: true } : false,
    max: 4,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    options: "-c statement_timeout=15000 -c TimeZone=UTC",
    application_name: "volvel",
    types: typesWith(config.readJson),
    ...(config.stream ? { stream: config.stream } : {}),
  });
  // An idle connection the source closes must not take the control plane down.
  pool.on("error", () => {});
  // Nor one it closes in the middle of a query: the source is a server of the tenant's choosing.
  surviveLostConnections(pool);
  return new Kysely({ dialect: new PostgresDialect({ pool }) });
}
