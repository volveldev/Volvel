import {
  type DatabaseConnection,
  type Driver,
  Kysely,
  MssqlAdapter,
  MssqlIntrospector,
  MssqlQueryCompiler,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
} from "kysely";

/** A statement as an engine's own compiler wrote it: its SQL and its bound values, in order. */
export interface RelayedStatement {
  sql: string;
  parameters: readonly unknown[];
}

/** The adapters of relayed databases: a database, or a transaction of one, is known by its own. */
const relayed = new WeakSet<object>();

/**
 * Whether `db` is relayed, so that the row layer sends it nothing but its reads: no session setting
 * (#594). A stand-in that has no executor (a test's recorder) is not.
 */
// biome-ignore lint/suspicious/noExplicitAny: any database
export function isRelayed(db: Kysely<any>): boolean {
  try {
    return relayed.has(db.getExecutor().adapter);
  } catch {
    return false;
  }
}

/** What answers a statement somewhere else: its rows, as objects by column name. */
export type Relay = (statement: RelayedStatement) => Promise<Record<string, unknown>[]>;

/** The engines a statement can be compiled for and relayed. */
export type RelayedEngine = "postgres" | "mysql" | "sqlserver";

/**
 * A database the platform does not connect to (decision 0024 §3): a statement is compiled here in
 * the engine's own dialect, then handed to `relay`, which has it run where the database is (a
 * worker on the client's network) and gives back its rows. Each statement is on its own: there is
 * no transaction to hold, and none may be begun.
 */
// biome-ignore lint/suspicious/noExplicitAny: an external database has no schema known in advance
export function relayedDb(engine: RelayedEngine, relay: Relay): Kysely<any> {
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: { sql: string; parameters: readonly unknown[] }) {
      const rows = await relay({ sql: compiled.sql, parameters: compiled.parameters });
      return { rows } as QueryResult<R>;
    },
    // biome-ignore lint/correctness/useYield: it only refuses
    async *streamQuery() {
      throw new Error("A relayed read is one statement at a time: it is not streamed.");
    },
  };
  const noTransaction = async () => {
    throw new Error("A relayed read is one statement: it holds no transaction.");
  };
  const driver: Driver = {
    init: async () => {},
    acquireConnection: async () => connection,
    beginTransaction: noTransaction,
    commitTransaction: noTransaction,
    rollbackTransaction: noTransaction,
    releaseConnection: async () => {},
    destroy: async () => {},
  };
  const db = new Kysely({
    dialect: {
      createDriver: () => driver,
      createQueryCompiler: () =>
        engine === "mysql"
          ? new MysqlQueryCompiler()
          : engine === "sqlserver"
            ? new MssqlQueryCompiler()
            : new PostgresQueryCompiler(),
      createAdapter: () =>
        engine === "mysql"
          ? new MysqlAdapter()
          : engine === "sqlserver"
            ? new MssqlAdapter()
            : new PostgresAdapter(),
      createIntrospector: (db) =>
        engine === "mysql"
          ? new MysqlIntrospector(db)
          : engine === "sqlserver"
            ? new MssqlIntrospector(db)
            : new PostgresIntrospector(db),
    },
  });
  relayed.add(db.getExecutor().adapter);
  return db;
}
