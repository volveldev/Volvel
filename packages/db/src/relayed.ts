import {
  type DatabaseConnection,
  type Driver,
  Kysely,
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

/** What answers a statement somewhere else: its rows, as objects by column name. */
export type Relay = (statement: RelayedStatement) => Promise<Record<string, unknown>[]>;

/** The engines a statement can be compiled for and relayed. SQL Server's comes with its rows (#591). */
export type RelayedEngine = "postgres" | "mysql";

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
  const mysql = engine === "mysql";
  return new Kysely({
    dialect: {
      createDriver: () => driver,
      createQueryCompiler: () => (mysql ? new MysqlQueryCompiler() : new PostgresQueryCompiler()),
      createAdapter: () => (mysql ? new MysqlAdapter() : new PostgresAdapter()),
      createIntrospector: (db) =>
        mysql ? new MysqlIntrospector(db) : new PostgresIntrospector(db),
    },
  });
}
