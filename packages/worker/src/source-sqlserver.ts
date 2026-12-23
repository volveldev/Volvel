/**
 * Reading a SQL Server source on a worker (decision 0023, #591): the same `SourceReader` as
 * Postgres's, on `tedious` directly, signed in with a SQL login, a Microsoft Entra token or the worker's own Azure identity (decision 0025, `sqlserver-sign-in.ts`). Imported only by
 * a task that reads a SQL Server (`source.ts`'s `lazyReader`), so no other read loads `tedious`.
 *
 * Every value leaves the source as text, written in the SELECT by SQL Server's half of the one
 * type map (`sqlserverTextSql`): `tedious` would give a `decimal` as a JavaScript number and a
 * `datetime2` as a `Date`, losing digits. A time without a zone is read as its wall time and turned
 * into a moment here, by Postgres's rule (`wallToMoment`), never by the source's `AT TIME ZONE`.
 *
 * One moment (decision 0023 §5): snapshot isolation where the database allows it; where only read
 * committed snapshot is on, one statement for the rows, bounded by a high mark read first; else
 * read committed, which the run record says. The reader never changes the database's settings.
 */
import { checkedConnector } from "@volvel/manifest/addresses";
import {
  boundsSql,
  float32Text,
  type SourceTypeAnswer,
  SQLSERVER_TYPE_SQL,
  type SqlServerType,
  sqlserverColumnType,
  sqlserverName,
  sqlserverTextSql,
  type WallBound,
  wallBound,
  wallToMoment,
} from "@volvel/manifest/source-types";
import { type SqlServerIsolation, sourceChanged } from "@volvel/manifest/source-words";
import { Connection, Request, TYPES } from "tedious";
import {
  columnChanged,
  FETCH_ROWS,
  fitted,
  type ListedTable,
  type ReadColumn,
  type ReadSummary,
  SELECT_MS,
  type SelectType,
  type ServedSqlServer,
  SOURCE_STATEMENT_MS,
  type SourceAllowance,
  SourceError,
  type SourceReader,
  type SourceRow,
  type SourceTable,
  sourceGuard,
  sourceWords,
} from "./source.js";
import { type SqlServerAuthentication, sqlserverSignIn } from "./sqlserver-sign-in.js";

/** A source that does not answer a connection in this long is given up on. */
const CONNECT_MS = 10_000;
/** A lock the read waits for longer than this ends it, rather than holding the source's writers. */
const LOCK_MS = 30_000;
/** Fetches held ahead of the landing before the source is asked to wait. */
const AHEAD = 2;

/** A column of a SQL Server table, as its catalog says it. */
interface SqlServerColumn extends SqlServerType {
  name: string;
  nullable: boolean;
}

type Value = string | null;

/** The time types whose values are read as their wall time, and turned into a moment here. */
const WALL = new Set(["datetime2", "datetime", "smalldatetime"]);

/** A bound that is a value of the column's own, not a moment in a zone. */
const plain = (value: string): WallBound => ({ at: value, exact: true });

/**
 * How a column's value is bound in a window's bound: the moment turned into the column's own time,
 * so an index on it still serves the read (decision 0023 §6).
 */
function boundOf(column: SqlServerType, zone: string | undefined) {
  if (WALL.has(column.type))
    return {
      sql: (name: string) => `cast(@${name} as datetime2)`,
      value: (moment: string) => wallBound(moment, zone ?? "UTC"),
    };
  if (column.type === "datetimeoffset")
    return {
      sql: (name: string) => `cast(@${name} as datetimeoffset)`,
      // The moment's UTC wall time: SQL Server reads an offset-less datetimeoffset as UTC.
      value: (moment: string) => wallBound(moment, "UTC"),
    };
  if (column.type === "date")
    return { sql: (name: string) => `cast(@${name} as date)`, value: plain };
  if (["decimal", "numeric", "money", "smallmoney"].includes(column.type))
    return { sql: (name: string) => `cast(@${name} as decimal(38, 10))`, value: plain };
  if (["tinyint", "smallint", "int", "bigint", "timestamp", "rowversion"].includes(column.type))
    return { sql: (name: string) => `cast(@${name} as bigint)`, value: plain };
  return { sql: (name: string) => `@${name}`, value: plain };
}

/** The wall time a column holds, as its moment in `zone`, for Postgres to cast. */
const toMoment = (zone: string) => (wall: string) => wallToMoment(wall, zone);

/**
 * A moment as Postgres writes a `timestamptz` in UTC, as the run's window says Postgres's own
 * high mark: `2026-01-02 00:00:00.5+00`.
 */
function postgresMoment(moment: string): string {
  const parts = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(?:Z|\+00)$/.exec(moment);
  if (!parts) return moment;
  const fraction = (parts[3] ?? "").slice(0, 6).replace(/0+$/, "");
  return `${parts[1]} ${parts[2]}${fraction ? `.${fraction}` : ""}+00`;
}

/** Opens a reader of a SQL Server source. It connects at its first use. */
export function openSqlServerReader(
  path: string,
  source: ServedSqlServer,
  options: { allowance?: SourceAllowance | undefined } = {},
): SourceReader {
  const { check, refuseHost } = sourceGuard(source.host, options.allowance);
  const words = sourceWords(path, source, options.allowance);
  const schema = source.schema;
  const from = (table: string) => `${sqlserverName(schema)}.${sqlserverName(table)}`;

  let connection: Connection | undefined;
  let opening: Promise<Connection> | undefined;
  let busy = false;

  const open = (): Promise<Connection> => {
    opening ??= (async () => {
      refuseHost();
      // The worker's own Azure identity is asked for its token first: a host with none is said
      // as that, not as a refused sign-in (decision 0025 §6).
      return sqlserverSignIn(source.signIn, options.allowance);
    })()
      .then((authentication) => connect(authentication))
      .then(async (made) => {
        try {
          await batch(made, `set lock_timeout ${LOCK_MS}; set deadlock_priority low;`);
        } catch (error) {
          // A connection whose session the server refuses is closed, never read from.
          connection = undefined;
          made.close();
          throw error;
        }
        return made;
      })
      .catch((error: unknown) => {
        opening = undefined;
        throw words(error);
      });
    return opening;
  };

  const connect = (authentication: SqlServerAuthentication): Promise<Connection> =>
    new Promise<Connection>((resolve, reject) => {
      const made = new Connection({
        server: source.host,
        authentication,
        options: {
          port: source.port,
          database: source.database,
          // Always encrypted (decision 0023 §2): only the check of the certificate is a choice.
          encrypt: true,
          trustServerCertificate: source.tls === "encrypt",
          appName: "volvel-extract",
          readOnlyIntent: true,
          connectTimeout: CONNECT_MS,
          requestTimeout: SOURCE_STATEMENT_MS,
          useUTC: true,
          // The socket is made here, so every server it goes to is checked: the host, and the
          // one a login answered with a routing token sends it on to.
          ...(check ? { connector: checkedConnector(source, check) } : {}),
        },
      });
      // A source that closes the connection must not take the task's process down. Its debug
      // output is never turned on: it prints the login (decision 0025 §5).
      made.on("error", () => {});
      const numbers: number[] = [];
      made.on("errorMessage", (message) => numbers.push(message.number));
      made.connect((error) => {
        if (error) {
          // The first number says why a sign-in was refused (4060: no such database).
          const first = numbers.find((one) => one !== 18456) ?? numbers[0];
          if (first !== undefined) Object.assign(error, { number: first });
          // How it signed in: a `18456` to an Entra token means the database has no user for it.
          const { signIn } = source;
          Object.assign(error, {
            signIn: signIn.kind === "entra-token" && signIn.of ? signIn.of : signIn.kind,
          });
          made.close();
          reject(error);
          return;
        }
        connection = made;
        resolve(made);
      });
    });

  /** Runs one statement, with its values bound as text, and gives back its rows as arrays. */
  const run = (
    db: Connection,
    text: string,
    values: Record<string, string | number | null> = {},
  ): Promise<Value[][]> =>
    new Promise((resolve, reject) => {
      const rows: Value[][] = [];
      const request = new Request(text, (error) => (error ? reject(error) : resolve(rows)));
      for (const [name, value] of Object.entries(values)) {
        if (typeof value === "number") request.addParameter(name, TYPES.Int, value);
        else request.addParameter(name, TYPES.NVarChar, value);
      }
      request.on("row", (columns: { value: unknown }[]) =>
        rows.push(columns.map((column) => (column.value === null ? null : String(column.value)))),
      );
      if (Object.keys(values).length > 0) db.execSql(request);
      else db.execSqlBatch(request);
    });
  const batch = (db: Connection, text: string) => run(db, text);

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

  const describeIn = async (db: Connection, tables?: string[]): Promise<SourceTable[]> => {
    const named = (tables ?? []).slice(0, 2000);
    const values: Record<string, string> = { schema };
    named.forEach((name, index) => {
      values[`t${index}`] = name;
    });
    const only =
      tables === undefined
        ? ""
        : named.length === 0
          ? "and 1 = 0"
          : `and o.name in (${named.map((_, index) => `@t${index}`).join(", ")})`;
    const columns = await run(
      db,
      `select o.name, c.name, ${SQLSERVER_TYPE_SQL}, case when c.max_length > 0 and type_name(c.system_type_id) in ('nchar', 'nvarchar')
           then c.max_length / 2 else cast(c.max_length as int) end, cast(c.precision as int),
         cast(c.scale as int), cast(c.is_nullable as int),
         case when type_name(c.system_type_id) in ('char', 'varchar', 'text') then c.collation_name end
       from sys.objects o
       join sys.schemas s on s.schema_id = o.schema_id
       join sys.columns c on c.object_id = o.object_id
       left join sys.types t on t.user_type_id = c.user_type_id
       where s.name = @schema and o.type in ('U', 'V') and o.is_ms_shipped = 0 ${only}
       order by o.name, c.column_id`,
      values,
    );
    const keys = await run(
      db,
      `select o.name, c.name
       from sys.indexes i
       join sys.objects o on o.object_id = i.object_id
       join sys.schemas s on s.schema_id = o.schema_id
       join sys.index_columns ic on ic.object_id = i.object_id and ic.index_id = i.index_id
         and ic.key_ordinal = 1
       join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
       where s.name = @schema and i.is_primary_key = 1 ${only}
         and not exists (select 1 from sys.index_columns k
           where k.object_id = i.object_id and k.index_id = i.index_id and k.key_ordinal > 1)`,
      values,
    );
    // About how many rows each table holds (#672): the partition statistics where the login may
    // read them, else the catalog's own figure. A heap or a clustered index, never a count.
    const counts = await run(
      db,
      `if has_perms_by_name(db_name(), 'DATABASE', 'VIEW DATABASE STATE') = 1
         select o.name, sum(p.row_count)
         from sys.dm_db_partition_stats p
         join sys.objects o on o.object_id = p.object_id
         join sys.schemas s on s.schema_id = o.schema_id
         where s.name = @schema and o.type = 'U' and p.index_id in (0, 1) ${only}
         group by o.name
       else
         select o.name, sum(p.rows)
         from sys.partitions p
         join sys.objects o on o.object_id = p.object_id
         join sys.schemas s on s.schema_id = o.schema_id
         where s.name = @schema and o.type = 'U' and p.index_id in (0, 1) ${only}
         group by o.name`,
      values,
    );
    const rowsOf = new Map(
      counts.map(([table, rows]) => [table as string, rows === null ? null : Number(rows)]),
    );
    const keyOf = new Map(keys.map(([table, column]) => [table as string, column as string]));
    const found = new Map<string, SourceTable>();
    for (const [table, name, type, maxLength, precision, scale, nullable, collation] of columns) {
      const at = table as string;
      let one = found.get(at);
      if (!one) {
        one = {
          name: at,
          columns: [],
          key: keyOf.get(at) ?? null,
          connector: "sqlserver",
          rows: rowsOf.get(at) ?? null,
        };
        found.set(at, one);
      }
      one.columns.push({
        name: name as string,
        type: type as string,
        maxLength: Number(maxLength),
        precision: Number(precision),
        scale: Number(scale),
        nullable: nullable === "1",
        ...(collation ? { collation } : {}),
      });
    }
    return [...found.values()];
  };

  /** A table's columns now, or the words that say to deploy again when it is gone. */
  const columnsOf = async (db: Connection, table: string) => {
    const [now] = await describeIn(db, [table]);
    if (!now) throw new SourceError(sourceChanged(path, table));
    return new Map(now.columns.map((column) => [column.name, column as SqlServerColumn]));
  };

  /** The select list, and how each value is turned into its text, for the columns asked. */
  const plan = (table: string, asked: ReadColumn[], have: Map<string, SqlServerColumn>) => {
    const select: string[] = [];
    const turn: ((value: string) => string)[] = [];
    const turned: number[] = [];
    asked.forEach((column, index) => {
      const found = have.get(column.name);
      if (!found || sqlserverColumnType(found).type === null)
        throw new SourceError(sourceChanged(path, table));
      select.push(sqlserverTextSql(column.name, found));
      if (WALL.has(found.type)) {
        const zone =
          typeof column.conversion === "object" ? column.conversion.zone : ("UTC" as const);
        turned.push(index);
        turn.push(toMoment(zone));
      } else if (found.type === "real") {
        // Style 3 writes the digits of the `float` a `real` widens to: 0.10000000149011612.
        turned.push(index);
        turn.push(float32Text);
      }
    });
    const convert = (row: Value[]): SourceRow => {
      for (let i = 0; i < turned.length; i++) {
        const at = turned[i] as number;
        const value = row[at];
        if (value !== null && value !== undefined)
          row[at] = (turn[i] as (v: string) => string)(value);
      }
      return row;
    };
    return { select: select.join(", "), convert };
  };

  /** How the database lets a read be one moment: it is never changed here. */
  const isolationOf = async (db: Connection): Promise<SqlServerIsolation> => {
    const [row] = await run(
      db,
      "select cast(snapshot_isolation_state as int), cast(is_read_committed_snapshot_on as int) from sys.databases where database_id = db_id()",
    );
    if (row?.[0] === "1") return "snapshot";
    return row?.[1] === "1" ? "read committed snapshot" : "read committed";
  };

  return {
    describe: (tables) => hold((db) => describeIn(db, tables)),

    list: ({ after, most }) =>
      hold(async (db) => {
        // Names compare by their code points, so the next part starts where this one ends. A
        // column's JSON is about 128 bytes, its names apart; a table's, 70 and its name twice.
        const found = await run(
          db,
          `select top (@most) o.name,
             cast(70 + 3 * datalength(o.name) + coalesce((
               select sum(128 + 3 * datalength(c.name) / 2 + coalesce(datalength(t.name), 34)
                 + coalesce(datalength(c.collation_name), 0) / 2)
               from sys.columns c left join sys.types t on t.user_type_id = c.user_type_id
               where c.object_id = o.object_id), 0) as int)
           from sys.objects o
           join sys.schemas s on s.schema_id = o.schema_id
           where s.name = @schema and o.type in ('U', 'V') and o.is_ms_shipped = 0
             and (@after is null or o.name collate Latin1_General_BIN2 > @after collate Latin1_General_BIN2)
           order by o.name collate Latin1_General_BIN2`,
          { schema, after: after ?? null, most: Math.max(1, Math.floor(most)) },
        );
        return found.map(
          ([name, size]): ListedTable => ({
            name: name as string,
            size: Number(size),
          }),
        );
      }),

    sample: (table, columns, rows) =>
      hold(async (db) => {
        try {
          const { select, convert } = plan(table, columns, await columnsOf(db, table));
          const found = await run(
            db,
            `select top (${Math.max(0, Math.floor(rows))}) ${select} from ${from(table)}`,
          );
          return found.map(convert);
        } catch (error) {
          throw changedOr(error, path, table);
        }
      }),

    select: (statement, limits) =>
      hold(async (db) => {
        // SQL Server has no read-only transaction: a statement that is not a read is refused here,
        // and whatever one does is rolled back, in the words of a source that only lets its user read.
        if (!/^\s*(select|with)\b/i.test(statement.sql))
          throw Object.assign(new Error("Only a read is run."), { code: "25006" });
        const isolation = await isolationOf(db);
        await batch(
          db,
          `set transaction isolation level ${isolation === "snapshot" ? "snapshot" : "read committed"}; begin transaction;`,
        );
        try {
          const { columns, types, rows } = await selected(db, statement);
          return fitted(columns, rows, limits, types);
        } catch (error) {
          throw changedOr(error, path, statement.table);
        } finally {
          await batch(db, "if @@trancount > 0 rollback").catch(() => {});
        }
      }),

    read(table, columns, readOptions = {}) {
      let summary: ReadSummary | undefined;
      const fetchRows = readOptions.fetchRows ?? FETCH_ROWS;
      async function* chunks(): AsyncGenerator<SourceRow[]> {
        if (busy)
          throw new Error("The source's connection is in use by a read that has not ended.");
        busy = true;
        let db: Connection | undefined;
        let ended = false;
        let began = false;
        try {
          db = await open();
          const isolation = await isolationOf(db);
          if (isolation === "snapshot") {
            // The first statement after `begin` takes the snapshot: the columns are checked in it.
            await batch(db, "set transaction isolation level snapshot; begin transaction;");
            began = true;
          } else {
            await batch(db, "set transaction isolation level read committed;");
          }
          const [clock] = await run(db, "select convert(varchar(34), sysutcdatetime(), 126)");
          const at = postgresMoment(`${clock?.[0] ?? ""}Z`);
          // The table as this check reads it, for the source's schema history (decision 0026 §3).
          const [now] = await describeIn(db, [table]);
          const described = readOptions.expect ? (now ?? null) : undefined;
          if (!now) throw new SourceError(sourceChanged(path, table), described);
          const have = new Map(
            now.columns.map((column) => [column.name, column as SqlServerColumn]),
          );
          if (readOptions.expect) {
            const map = (column: SqlServerColumn): SourceTypeAnswer => sqlserverColumnType(column);
            const gone = readOptions.expect.some((column) =>
              columnChanged(column, have.get(column.name), map),
            );
            if (gone) throw new SourceError(sourceChanged(path, table), described);
          }
          const { select, convert } = plan(table, columns, have);
          const past = readOptions.past;
          const values: Record<string, string> = {};
          const where: string[] = [];
          let highMark: string | null = null;
          if (past) {
            const by = have.get(past.column);
            if (!by) throw new SourceError(sourceChanged(path, table));
            const bound = boundOf(by, past.zone);
            const exact = WALL.has(by.type) || by.type === "datetimeoffset" || by.type === "time";
            // The highest value, as the platform's text, and as the source holds it to bound the
            // rows with: a time's text is cut to the microsecond, and the row at its 100 ns is read.
            const [high] = await run(
              db,
              `select ${sqlserverTextSql("m", by)}, ${exact ? "convert(nvarchar(64), [m], 126)" : sqlserverTextSql("m", by)}
               from (select max(${sqlserverName(past.column)}) as [m] from ${from(table)}) as [x]`,
            );
            const text = high?.[0] ?? null;
            highMark =
              text === null
                ? null
                : WALL.has(by.type)
                  ? postgresMoment(toMoment(past.zone ?? "UTC")(text))
                  : by.type === "datetimeoffset"
                    ? postgresMoment(text)
                    : text;
            where.push(
              ...boundsSql(past, sqlserverName(past.column), bound.value, (value) => {
                const name = `b${Object.keys(values).length}`;
                values[name] = value;
                return bound.sql(name);
              }),
            );
            // Without a snapshot the rows are one statement, bounded by the mark read before it: a
            // row committed between the two past the mark is read next time, as a late row is.
            const raw = high?.[1] ?? null;
            if (isolation !== "snapshot" && raw !== null) {
              values.high = raw;
              // Compared as the column's own type. SQL Server compares a `datetime`, which counts
              // in 1/300 s, with a `datetime2` at its exact value: .123 is .12333…, above every
              // text of it, and the row the mark came from would be left out (#1018).
              const type = exact && by.type !== "time" ? by.type : null;
              where.push(
                `${sqlserverName(past.column)} <= ${type ? `cast(@high as ${type})` : bound.sql("high")}`,
              );
            }
          }
          const text = `select ${select} from ${from(table)}${where.length > 0 ? ` where ${where.join(" and ")}` : ""}`;
          let rows = 0;
          for await (const chunk of stream(db, text, values, fetchRows)) {
            rows += chunk.length;
            yield chunk.map(convert);
          }
          if (began) await batch(db, "commit");
          ended = true;
          summary = {
            rows,
            at,
            highMark,
            isolation,
            ...(described !== undefined ? { described } : {}),
          };
        } catch (error) {
          throw changedOr(error, path, table, words);
        } finally {
          // A read broken off, or failed, gives its snapshot back to the source at once.
          if (db && began && !ended) await batch(db, "if @@trancount > 0 rollback").catch(() => {});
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
      const made = connection;
      connection = undefined;
      opening = undefined;
      made?.close();
    },
  };
}

/**
 * The rows of a statement the control plane compiled (decision 0024 §9), bound as Kysely's SQL
 * Server driver binds them (`@1`, `@2`), each value as its text. The row layer's select list
 * already writes a decimal, a time and a date as text (`sqlserverTextSql`); a `bit` is `1` or `0`.
 */
function selected(
  db: Connection,
  statement: { sql: string; parameters: unknown[] },
): Promise<{ columns: string[]; types: SelectType[]; rows: SourceRow[] }> {
  return new Promise((resolve, reject) => {
    let columns: string[] = [];
    let types: SelectType[] = [];
    const rows: SourceRow[] = [];
    const request = new Request(statement.sql, (error) =>
      error ? reject(error) : resolve({ columns, types, rows }),
    );
    request.setTimeout(SELECT_MS);
    statement.parameters.forEach((value, index) => {
      request.addParameter(String(index + 1), parameterType(value), value);
    });
    request.on("columnMetadata", (described) => {
      const list = Array.isArray(described) ? described : Object.values(described);
      columns = list.map((column) => (column as { colName: string }).colName);
      // Each column's TDS type, so the control plane reads its text back as `tedious` gives it.
      types = list.map((column) => {
        const { type, dataLength } = column as { type?: { name?: string }; dataLength?: number };
        return { type: type?.name ?? "NVarChar", length: dataLength ?? 0 };
      });
    });
    request.on("row", (found: { value: unknown }[]) =>
      rows.push(found.map((column) => valueText(column.value))),
    );
    db.execSql(request);
  });
}

/** The type Kysely's SQL Server driver binds a value as. */
function parameterType(value: unknown) {
  if (typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value)))
    return value < -2147483648 || value > 2147483647 ? TYPES.BigInt : TYPES.Int;
  if (typeof value === "number") return TYPES.Float;
  if (typeof value === "boolean") return TYPES.Bit;
  return TYPES.NVarChar;
}

/** A value as `tedious` gives it, as text. */
function valueText(value: unknown): Value {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `\\x${value.toString("hex")}`;
  return String(value);
}

/**
 * The rows of one statement, a fetch at a time. `tedious` gives rows as events: the request is
 * paused while two fetches wait to be taken, so the source is held back by the landing.
 */
async function* stream(
  db: Connection,
  text: string,
  values: Record<string, string>,
  fetchRows: number,
): AsyncGenerator<Value[][]> {
  const waiting: Value[][][] = [];
  let batch: Value[][] = [];
  let done = false;
  let failed: Error | undefined;
  let wake: (() => void) | undefined;
  const request = new Request(text, (error) => {
    failed = error ?? undefined;
    done = true;
    if (batch.length > 0) waiting.push(batch);
    batch = [];
    wake?.();
  });
  for (const [name, value] of Object.entries(values)) {
    request.addParameter(name, TYPES.NVarChar, value);
  }
  request.on("row", (columns: { value: unknown }[]) => {
    batch.push(columns.map((column) => (column.value === null ? null : String(column.value))));
    if (batch.length >= fetchRows) {
      waiting.push(batch);
      batch = [];
      if (waiting.length >= AHEAD) request.pause();
      wake?.();
    }
  });
  if (Object.keys(values).length > 0) db.execSql(request);
  else db.execSqlBatch(request);
  let finished = false;
  try {
    for (;;) {
      const next = waiting.shift();
      if (next) {
        if (waiting.length < AHEAD) request.resume();
        yield next;
        continue;
      }
      if (done) break;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = undefined;
    }
    if (failed) throw failed;
    finished = true;
  } finally {
    // Broken off: the rest of the result is not wanted, and the connection is freed of it.
    if (!finished && !done) {
      request.resume();
      db.cancel();
    }
  }
}

/** A table or a column that is not there (208, 207), as the words that say to deploy again. */
function changedOr(
  error: unknown,
  path: string,
  table: string,
  words: (error: unknown) => Error = (e) => e as Error,
): Error {
  const number = (error as { number?: number }).number;
  if (number === 208 || number === 207) return new SourceError(sourceChanged(path, table));
  return words(error);
}
