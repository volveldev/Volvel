/**
 * Reading a MySQL source on a worker (decision 0023), on the same `SourceReader` interface as
 * Postgres's. `mysql2` is loaded when the reader first connects, never when the module is: a
 * Postgres read does not pay for it (#611, `load.test.ts`).
 *
 * Every value is read as the server's own text, through MySQL's text protocol and a `typeCast`
 * that never makes a `Date` or a number, and the SELECT writes each type's text as Postgres casts
 * it (`mysqlTextSql`, @volvel/manifest). A `datetime` is read as its wall time and turned into a
 * moment here, in the zone the extract names, by Postgres's rule (`wallToMoment`, decision 0023
 * §6). The session is UTC, so a `timestamp` is read as the moment MySQL keeps.
 *
 * A read is one moment: `repeatable read` and `start transaction with consistent snapshot, read
 * only` (§5). A table that keeps no snapshot (MyISAM) is read all the same, and its summary says
 * `isolation: none`.
 */
import { checkedConnect } from "@volvel/manifest/addresses";
import {
  boundsSql,
  float32Text,
  type MysqlType,
  mysqlTextSql,
  mysqlName as name,
  wallBound,
  wallToMoment,
} from "@volvel/manifest/source-types";
import { sourceChanged } from "@volvel/manifest/source-words";
import type { Connection, ConnectionOptions, FieldPacket, TypeCastField } from "mysql2";
import {
  CONNECT_MS,
  columnChanged,
  FETCH_ROWS,
  fitted,
  type ReadColumn,
  type ReadSummary,
  SELECT_MS,
  type ServedMysql,
  SOURCE_STATEMENT_MS,
  type SourceAllowance,
  type SourceColumn,
  SourceError,
  type SourceReader,
  type SourceRow,
  type SourceTable,
  sourceGuard,
  sourceWords,
} from "./source.js";

/**
 * A value as the server's text. MySQL sends a `json` column marked as binary, which `mysql2` would
 * read a byte a letter: its text is always UTF-8 (#1017).
 */
const textOf = (field: TypeCastField) =>
  field.type === "JSON" ? field.string("utf8") : field.string();

/** A `bit` value as the unsigned number its bytes hold, as text. */
const bitText = (bytes: Buffer | null) => {
  if (bytes == null) return null;
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value.toString();
};

/** How long a source may wait for the reader to take rows before it closes the connection: past the idle limit. */
const NET_WRITE_SECONDS = 600;

/** The engines whose reads are one moment. */
const SNAPSHOT_ENGINES = new Set(["innodb"]);

type Value = string | null;

/** A described column, as the one map reads a MySQL type. */
const typeOf = (column: SourceColumn): MysqlType => ({
  connector: "mysql",
  type: column.type,
  columnType: column.columnType,
});

/** Whether a column holds a time without a zone, read as a wall time. */
const isWall = (column: SourceColumn) => column.type.toLowerCase() === "datetime";

/** A moment's text as Postgres writes it: no trailing zeros in its fraction of a second. */
const trimmed = (text: string) =>
  text.replace(/(\.\d*?)0+(?=\+00$)/, "$1").replace(/\.(?=\+00$)/, "");

/** The zone a column's conversion reads it in: UTC unless the extract names one. */
const zoneOf = (column: ReadColumn) =>
  typeof column.conversion === "object" ? column.conversion.zone : "UTC";

export function openMysqlReader(
  path: string,
  source: ServedMysql,
  options: { allowance?: SourceAllowance | undefined } = {},
): SourceReader {
  const { check, refuseHost } = sourceGuard(source.host, options.allowance);
  const words = sourceWords(path, source, options.allowance);
  const database = source.database;

  let client: Connection | undefined;
  let opening: Promise<Connection> | undefined;
  let busy = false;

  const run = <T = Value[][]>(db: Connection, sql: string, values: unknown[] = [], arrays = true) =>
    new Promise<T>((resolve, reject) => {
      db.query({ sql, values, rowsAsArray: arrays }, (error, rows) =>
        error ? reject(error) : resolve(rows as T),
      );
    });

  const open = (): Promise<Connection> => {
    opening ??= (async () => {
      refuseHost();
      const mysql = (await import("mysql2")).default;
      const settings: ConnectionOptions = {
        host: source.host,
        port: source.port,
        user: source.user,
        database,
        ...(source.password !== undefined ? { password: source.password } : {}),
        // Never plain (decision 0023 §2): MySQL 8.4's sign-in needs TLS, and the server's key is
        // never fetched in the clear.
        ssl: { rejectUnauthorized: source.tls === "verify" },
        connectTimeout: CONNECT_MS,
        connectAttributes: { program_name: "volvel-extract" },
        charset: "utf8mb4",
        // Every value as the server's text: nothing moves with the worker's zone, no digit is lost.
        typeCast: textOf,
        ...(check ? { stream: () => checkedConnect(source, check) } : {}),
      };
      const made = mysql.createConnection(settings);
      // A source that closes the connection must not take the task's process down.
      made.on("error", () => {});
      await new Promise<void>((resolve, reject) =>
        made.connect((error) => (error ? reject(error) : resolve())),
      );
      // A connection whose session the server refuses is closed, never read from.
      try {
        await run(
          made,
          `set session time_zone = '+00:00', session transaction_read_only = on,
             session max_execution_time = ${SOURCE_STATEMENT_MS},
             session net_write_timeout = ${NET_WRITE_SECONDS},
             session wait_timeout = ${SOURCE_STATEMENT_MS / 1000},
             session transaction_isolation = 'REPEATABLE-READ'`,
        );
      } catch (error) {
        made.destroy();
        throw error;
      }
      client = made;
      return made;
    })().catch((error: unknown) => {
      opening = undefined;
      throw words(error);
    });
    return opening;
  };

  /** One statement at a time: a read holds the connection until its chunks are taken. */
  const hold = async <T>(work: (db: Connection) => Promise<T>): Promise<T> => {
    if (busy) throw new Error("The source's connection is in use by a read that has not ended.");
    busy = true;
    try {
      return await work(await open());
    } catch (error) {
      throw words(error);
    } finally {
      busy = false;
    }
  };

  /** Gives the connection up: a read broken off ends its snapshot with it. */
  const drop = () => {
    const open = client;
    client = undefined;
    opening = undefined;
    open?.destroy();
  };

  const describeIn = async (db: Connection, tables?: string[]): Promise<SourceTable[]> => {
    if (tables && tables.length === 0) return [];
    const only = tables ? ` and c.table_name in (${tables.map(() => "?").join(", ")})` : "";
    const columns = await run<Value[][]>(
      db,
      `select c.table_name, c.column_name, c.data_type, c.column_type, c.character_set_name,
         c.is_nullable, c.extra
       from information_schema.columns c
       where c.table_schema = ?${only}
       order by cast(c.table_name as binary), c.ordinal_position`,
      [database, ...(tables ?? [])],
    );
    const keys = await run<Value[][]>(
      db,
      `select k.table_name, min(k.column_name)
       from information_schema.key_column_usage k
       where k.table_schema = ? and k.constraint_name = 'PRIMARY'${only.replaceAll("c.", "k.")}
       group by k.table_name
       having count(*) = 1`,
      [database, ...(tables ?? [])],
    );
    const engines = await run<Value[][]>(
      db,
      `select t.table_name, t.engine, t.table_rows
       from information_schema.tables t
       where t.table_schema = ? and t.table_type = 'BASE TABLE'${only.replaceAll("c.", "t.")}`,
      [database, ...(tables ?? [])],
    );
    const keyOf = new Map(keys.map(([table, key]) => [table, key]));
    const engineOf = new Map(engines.map(([table, engine]) => [table, engine]));
    // About how many rows each holds, as InnoDB's statistics say (#672): a view has no figure.
    const rowsOf = new Map(
      engines.map(([table, , rows]) => [table, rows === null ? null : Number(rows)]),
    );
    const found = new Map<string, SourceTable>();
    for (const [table, column, type, columnType, charset, nullable, extra] of columns) {
      if (!table || !column || !type) continue;
      let described = found.get(table);
      if (!described) {
        const engine = engineOf.get(table);
        described = {
          name: table,
          columns: [],
          key: keyOf.get(table) ?? null,
          connector: "mysql",
          ...(engine && !SNAPSHOT_ENGINES.has(engine.toLowerCase()) ? { engine } : {}),
          rows: rowsOf.get(table) ?? null,
        };
        found.set(table, described);
      }
      described.columns.push({
        name: column,
        type: type.toLowerCase(),
        connector: "mysql",
        ...(columnType ? { columnType: columnType.toLowerCase() } : {}),
        ...(charset ? { charset } : {}),
        nullable: nullable === "YES",
        // Set by MySQL whenever the row changes: it says when a row changed (#672).
        ...(extra && /on update/i.test(extra) ? { onUpdate: true } : {}),
      });
    }
    return [...found.values()];
  };

  /** The SELECT of `columns` of `table`, each as its text, from the table's description. */
  const selectOf = (table: SourceTable, columns: ReadColumn[]) =>
    columns.map((asked) => {
      const column = table.columns.find((one) => one.name === asked.name);
      if (!column) throw new SourceError(sourceChanged(path, table.name));
      return mysqlTextSql(typeOf(column), name(column.name));
    });

  /**
   * Turns each wall time read into the moment it is in its column's zone, and each `float` into its
   * own fewest digits: it is read as a `double`, whose text has more (`mysqlTextSql`).
   */
  const shapedBy = (table: SourceTable, columns: ReadColumn[]) => {
    const at = columns.flatMap((asked, index) => {
      const column = table.columns.find((one) => one.name === asked.name);
      if (!column) return [];
      const zone = zoneOf(asked);
      if (isWall(column)) return [{ index, turn: (value: string) => wallToMoment(value, zone) }];
      return column.type === "float" ? [{ index, turn: float32Text }] : [];
    });
    return (row: Value[]): SourceRow => {
      for (const { index, turn } of at) {
        const value = row[index];
        if (value != null) row[index] = turn(value);
      }
      return row;
    };
  };

  /** The table, described in the snapshot, or the words that say to deploy again. */
  const described = async (db: Connection, table: string) => {
    const [found] = await describeIn(db, [table]);
    if (!found) throw new SourceError(sourceChanged(path, table));
    return found;
  };

  const from = (table: string) => `${name(database)}.${name(table)}`;

  return {
    describe: (tables) => hold((db) => describeIn(db, tables)),

    list: ({ after, most }) =>
      hold(async (db) => {
        // Names compare as their bytes, so the next part starts where this one ends. A column's
        // JSON is about 90 bytes past its name and types (its connector and nullable among them);
        // a table's, 40 and its name twice.
        const found = await run<Value[][]>(
          db,
          `select t.table_name,
             40 + 2 * length(t.table_name) + coalesce((
               select sum(90 + length(c.column_name) + length(c.data_type) + length(c.column_type)
                 + coalesce(length(c.character_set_name), 0))
               from information_schema.columns c
               where c.table_schema = t.table_schema and c.table_name = t.table_name), 0)
           from information_schema.tables t
           where t.table_schema = ? and (? is null or cast(t.table_name as binary) > cast(? as binary))
           order by cast(t.table_name as binary)
           limit ?`,
          [database, after ?? null, after ?? null, Math.max(1, Math.floor(most))],
        );
        return found.map(([table, size]) => ({ name: String(table), size: Number(size) }));
      }),

    sample: (table, columns, rows) =>
      hold(async (db) => {
        await run(db, "start transaction with consistent snapshot, read only");
        try {
          const found = await described(db, table);
          const shaped = shapedBy(found, columns);
          const read = await run<Value[][]>(
            db,
            `select ${selectOf(found, columns).join(", ")} from ${from(table)} limit ${Math.max(0, Math.floor(rows))}`,
          );
          return read.map(shaped);
        } catch (error) {
          throw changedOr(error, path, table);
        } finally {
          await run(db, "rollback").catch(() => {});
        }
      }),

    select: (statement, limits) =>
      hold(async (db) => {
        // This connection reads one statement for its task, so its limit is the statement's.
        await run(db, `set session max_execution_time = ${SELECT_MS}`);
        await run(db, "start transaction read only");
        try {
          const [rows, fields] = await new Promise<[Value[][], FieldPacket[]]>(
            (resolve, reject) => {
              db.query(
                {
                  sql: statement.sql,
                  values: statement.parameters,
                  rowsAsArray: true,
                  // A `bit` as its number, as the control plane's own read gives it; all else as text.
                  typeCast: (field) =>
                    field.type === "BIT" ? bitText(field.buffer()) : textOf(field),
                },
                (error, found, described) =>
                  error
                    ? reject(error)
                    : resolve([found as Value[][], (described ?? []) as FieldPacket[]]),
              );
            },
          );
          return fitted(
            fields.map((field) => field.name),
            rows as SourceRow[],
            limits,
            // Its type and length as the protocol gave them, for the control plane to read it back.
            fields.map((field) => ({
              type: field.columnType ?? field.type ?? 253,
              length: field.columnLength ?? field.length ?? 0,
            })),
          );
        } catch (error) {
          throw changedOr(error, path, statement.table);
        } finally {
          await run(db, "rollback").catch(() => {});
        }
      }),

    read(table, columns, readOptions = {}) {
      let summary: ReadSummary | undefined;
      const fetchRows = readOptions.fetchRows ?? FETCH_ROWS;
      async function* chunks(): AsyncGenerator<SourceRow[]> {
        if (busy)
          throw new Error("The source's connection is in use by a read that has not ended.");
        busy = true;
        let ended = false;
        let db: Connection | undefined;
        try {
          db = await open();
          await run(db, "start transaction with consistent snapshot, read only");
          // The snapshot is taken: what follows reads that one moment.
          const [[clock] = []] = await run<Value[][]>(
            db,
            "select date_format(utc_timestamp(6), '%Y-%m-%d %H:%i:%s.%f')",
          );
          const at = clock ? trimmed(`${clock}+00`) : "";
          // The table as the check reads it, for the source's schema history (decision 0026 §3).
          const [now] = await describeIn(db, [table]);
          const checked = readOptions.expect ? (now ?? null) : undefined;
          if (!now) throw new SourceError(sourceChanged(path, table), checked);
          const found = now;
          if (readOptions.expect) {
            const gone = readOptions.expect.some((column) =>
              columnChanged(
                column,
                found.columns.find((one) => one.name === column.name),
              ),
            );
            if (gone) throw new SourceError(sourceChanged(path, table), checked);
          }
          const past = readOptions.past;
          const where: string[] = [];
          const values: string[] = [];
          let highMark: string | null = null;
          if (past) {
            const by = found.columns.find((one) => one.name === past.column);
            if (!by) throw new SourceError(sourceChanged(path, table));
            const wall = isWall(by);
            const zone = past.zone ?? "UTC";
            // A moment's bound is turned into the column's own time, not the column into a
            // moment, so an index on the column still serves the read.
            where.push(
              ...boundsSql(
                past,
                name(by.name),
                (value) =>
                  wall || by.type === "timestamp"
                    ? wallBound(value, wall ? zone : "UTC")
                    : { at: value, exact: true },
                (value) => {
                  values.push(value);
                  return "?";
                },
              ),
            );
            const [[high] = []] = await run<Value[][]>(
              db,
              `select ${mysqlTextSql(typeOf(by), `max(${name(by.name)})`)} from ${from(table)}`,
            );
            highMark =
              high == null ? null : wall ? trimmed(wallToMoment(high, zone)) : trimmed(high);
          }
          const shaped = shapedBy(found, columns);
          const query = db.query({
            sql: `select ${selectOf(found, columns).join(", ")} from ${from(table)}${where.length > 0 ? ` where ${where.join(" and ")}` : ""}`,
            values,
            rowsAsArray: true,
          });
          let rows = 0;
          let chunk: SourceRow[] = [];
          // Held back by the socket: a row is fetched as the landing takes the last.
          for await (const row of query.stream({ highWaterMark: fetchRows })) {
            chunk.push(shaped(row as Value[]));
            if (chunk.length >= fetchRows) {
              rows += chunk.length;
              yield chunk;
              chunk = [];
            }
          }
          if (chunk.length > 0) {
            rows += chunk.length;
            yield chunk;
          }
          await run(db, "commit");
          ended = true;
          summary = {
            rows,
            at,
            highMark,
            ...(checked !== undefined ? { described: checked } : {}),
            ...(found.engine ? { isolation: "none" as const } : {}),
          };
        } catch (error) {
          throw changedOr(error, path, table, words);
        } finally {
          // A read broken off, or failed, gives its snapshot back to the source at once: the
          // rows still coming cannot be stopped but by closing the connection.
          if (db && !ended) drop();
          busy = false;
        }
      }
      return {
        chunks: { [Symbol.asyncIterator]: chunks },
        summary() {
          if (!summary) throw new Error("The read has not ended: its rows are not all taken.");
          return summary;
        },
      };
    },

    async close() {
      const open = client;
      client = undefined;
      opening = undefined;
      if (!open) return;
      await new Promise<void>((resolve) => open.end(() => resolve()));
    },
  };
}

/** A table or a column that is not there, as the words that say to deploy again. */
function changedOr(
  error: unknown,
  path: string,
  table: string,
  words: (error: unknown) => Error = (e) => e as Error,
): Error {
  const code = (error as { code?: string }).code;
  if (code === "ER_NO_SUCH_TABLE" || code === "ER_BAD_FIELD_ERROR")
    return new SourceError(sourceChanged(path, table));
  return words(error);
}
