import { type LookupFunction, connect as netConnect } from "node:net";
import { Kysely, MysqlDialect, type MysqlPool } from "kysely";
import type { PoolOptions, TypeCastField } from "mysql2";

export interface ExternalMysql {
  host: string;
  port: number;
  /** Also the schema whose tables are read. */
  database: string;
  user: string;
  password?: string | undefined;
  /** Always encrypted: `verify` checks the server's certificate, `encrypt` does not. */
  tls: "verify" | "encrypt";
  /**
   * Resolves the host when the connection is made. A lookup that refuses an address stops the
   * connection to it: the address checked is the one used.
   */
  lookup?: LookupFunction | undefined;
}

/** A day, month or year of 0: MySQL's zero date, which no moment is. */
const ZERO = /^0000-|-00(?:[- ]|$)/;

/**
 * Values as the row layer reads them from any engine: a time as ISO 8601 in UTC (the session is
 * UTC, and a `datetime` is read as UTC, as an extract reads it unless `zones:` says otherwise), a
 * date as its text, a zero date as empty, `json` parsed, `tinyint(1)` and `bit(1)` as booleans,
 * and every number as the server's text, for the row layer to keep exact where a double cannot.
 */
function typeCast(field: TypeCastField): unknown {
  switch (field.type) {
    case "DATETIME":
    case "TIMESTAMP": {
      const text = field.string();
      return text == null || ZERO.test(text) ? null : `${text.replace(" ", "T")}Z`;
    }
    case "DATE": {
      const text = field.string();
      return text == null || ZERO.test(text) ? null : text;
    }
    case "JSON": {
      const text = field.string();
      return text == null ? null : JSON.parse(text);
    }
    case "BIT": {
      const bytes = field.buffer();
      if (bytes == null) return null;
      let value = 0n;
      for (const byte of bytes) value = (value << 8n) | BigInt(byte);
      return field.length === 1 ? value === 1n : value.toString();
    }
    case "TINY": {
      const text = field.string();
      if (text == null) return null;
      return field.length === 1 ? text !== "0" : text;
    }
    default:
      return field.string();
  }
}

/**
 * Opens a small pool to a MySQL database that is not the platform's own: a data source a
 * workspace has bound (decision 0023 §3). Like Postgres's (`openExternalPostgres`): 4
 * connections, a server that does not answer in five seconds is given up on, a statement is cut
 * off after fifteen. The session is UTC and read-only: MySQL sources are read in 0.12, never
 * written. `mysql2` is loaded when the pool first connects, so an instance with no MySQL source
 * never loads it.
 */
// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
export function openExternalMysql(config: ExternalMysql): Kysely<any> {
  return new Kysely({
    dialect: new MysqlDialect({
      pool: async () => {
        const mysql = (await import("mysql2")).default;
        const options: PoolOptions = {
          host: config.host,
          port: config.port,
          database: config.database,
          user: config.user,
          ...(config.password !== undefined ? { password: config.password } : {}),
          // Never plain (decision 0023 §2).
          ssl: { rejectUnauthorized: config.tls === "verify" },
          connectionLimit: 4,
          maxIdle: 4,
          idleTimeout: 30_000,
          connectTimeout: 5_000,
          charset: "utf8mb4",
          connectAttributes: { program_name: "volvel" },
          typeCast,
          ...(config.lookup
            ? {
                stream: () =>
                  netConnect({ host: config.host, port: config.port, lookup: config.lookup }),
              }
            : {}),
        };
        const pool = mysql.createPool(options);
        pool.on("connection", (connection) => {
          // A connection the source closes must not take the control plane down.
          connection.on("error", () => {});
          connection.query(
            "set session time_zone = '+00:00', session transaction_read_only = on, session max_execution_time = 15000",
            () => {},
          );
        });
        return pool as unknown as MysqlPool;
      },
    }),
  });
}
