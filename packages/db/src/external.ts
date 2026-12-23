import type { Socket } from "node:net";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { KEEP_ALIVE, surviveLostConnections } from "./lost-connection.js";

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
  /**
   * Makes the shortest text of a `real` from the text of all its digits, which a Postgres before 12
   * gives (`float32Text` of `@volvel/manifest`): 0.1, not 0.100000001.
   */
  real?: ((text: string) => string) | undefined;
}

/** Postgres's OID of a `real`. */
const FLOAT4 = 700;

/**
 * The session every connection reads in: statements cut off after fifteen seconds, and each value
 * written the same way whatever the server, the database or the user is set to, as the worker's
 * reader sets it (`TEXT_SETTINGS`): `pg` reads dates written as `ISO` only, and
 * `extra_float_digits` gives every digit of a float, which a Postgres before 12 rounds (#1022, #1023).
 */
const SESSION = `select set_config('statement_timeout', '15000', false),
  set_config('TimeZone', 'UTC', false),
  set_config('DateStyle', 'ISO, YMD', false),
  set_config('IntervalStyle', 'postgres', false),
  set_config('extra_float_digits', '3', false)`;

/**
 * Opens a small pool to a database that is not the platform's own: an
 * external data source a workspace has bound. Statements are cut off after
 * fifteen seconds, and a server that does not answer in five is given up on.
 */
// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
export function openExternalPostgres(config: ExternalPostgres): Kysely<any> {
  const { real } = config;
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
    application_name: "volvel",
    ...KEEP_ALIVE,
    // Set once connected, not as startup options, which a pooler such as PgBouncer refuses. A
    // connection whose session the server refuses is closed, never read from.
    onConnect: async (client) => {
      await client.query(SESSION);
    },
    ...(real
      ? {
          types: {
            getTypeParser: (type: number, format?: "text" | "binary") =>
              type === FLOAT4 && format !== "binary"
                ? (text: string) => Number(real(text))
                : pg.types.getTypeParser(type, format as "text"),
          } as pg.CustomTypesConfig,
        }
      : {}),
    ...(config.stream ? { stream: config.stream } : {}),
  });
  // An idle connection the source closes must not take the control plane down.
  pool.on("error", () => {});
  // Nor one it closes in the middle of a query: the source is a server of the tenant's choosing.
  surviveLostConnections(pool);
  return new Kysely({ dialect: new PostgresDialect({ pool }) });
}
