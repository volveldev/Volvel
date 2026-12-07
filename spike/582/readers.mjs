// Spike #582: throwaway readers of MySQL and SQL Server on the shape of the worker's SourceReader
// (packages/worker/src/source.ts). Every value leaves the source as text. Never merged.
import mysql from "mysql2";
import tedious from "tedious";

const FETCH_ROWS = 5000;
const STATEMENT_MS = 5 * 60_000;

// ---------------- MySQL ----------------
const myIdent = (n) => "`" + n.replaceAll("`", "``") + "`";
const myLit = (t) => "'" + t.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";

/** The SELECT expression of a column, as text, by its MySQL type (DATA_TYPE, COLUMN_TYPE). */
export function mySelected(col) {
  const n = myIdent(col.name);
  switch (col.conversion) {
    case "bit":
      return `cast(${n} as unsigned)`; // bit(1) is read as 0/1; bit(n) as its number
    case "hex":
      return `hex(${n})`;
    case "date": // a zero date ('0000-00-00', '2020-00-00') is no day: read as null
      return `if(month(${n}) = 0 or dayofmonth(${n}) = 0, null, ${n})`;
    case "zone": // a datetime read as a moment in a zone: written as UTC text
      return `date_format(convert_tz(${n}, ${myLit(col.zone)}, '+00:00'), '%Y-%m-%d %H:%i:%s.%f')`;
    default:
      return n; // the text protocol already sends the server's own text
  }
}

export function openMysqlReader(source, { fetchRows = FETCH_ROWS, snapshot = true } = {}) {
  let conn;
  const open = async () => {
    if (conn) return conn;
    conn = mysql.createConnection({
      host: source.host,
      port: source.port,
      user: source.user,
      password: source.password,
      database: source.database,
      ssl: source.ssl === "verify" ? { rejectUnauthorized: true } : { rejectUnauthorized: false },
      connectTimeout: 10_000,
      // Every value as the server's text: never a Date, never a JS number.
      typeCast: (field, next) => {
        const t = field.type;
        if (t === "BLOB" || t === "TINY_BLOB" || t === "MEDIUM_BLOB" || t === "LONG_BLOB" || t === "VAR_STRING" || t === "STRING" || t === "JSON")
          return field.string("utf8");
        return field.string();
      },
      connectAttributes: { program_name: "volvel-extract" },
      supportBigNumbers: true,
      bigNumberStrings: true,
      dateStrings: true,
    });
    conn.on("error", () => {});
    const p = conn.promise();
    await p.query(`set session time_zone = '+00:00', session transaction_read_only = on,
      session max_execution_time = ${STATEMENT_MS}, session net_write_timeout = 600,
      session wait_timeout = ${STATEMENT_MS / 1000}, session sql_mode = concat(@@sql_mode, '')`);
    return conn;
  };
  const q = async (text, params) => (await (await open()).promise().query(text, params))[0];
  return {
    async describe(tables) {
      return q(
        `select table_name as \`table\`, column_name as name, data_type as type, column_type as columnType,
           is_nullable = 'YES' as nullable, character_set_name as charset, column_key as \`key\`
         from information_schema.columns where table_schema = database() ${tables ? "and table_name in (?)" : ""}
         order by table_name, ordinal_position`,
        tables ? [tables] : [],
      );
    },
    read(table, columns, opts = {}) {
      let summary;
      async function* chunks() {
        const c = await open();
        const p = c.promise();
        if (snapshot) {
          await p.query("set transaction isolation level repeatable read");
          await p.query("start transaction with consistent snapshot, read only");
        } else {
          await p.query("start transaction read only");
        }
        let ended = false;
        try {
          const [[{ at }]] = await p.query("select date_format(utc_timestamp(6), '%Y-%m-%d %H:%i:%s.%f') as at");
          let highMark = null;
          const past = opts.past;
          if (past) {
            const [[{ high }]] = await p.query(`select max(${myIdent(past.column)}) as high from ${myIdent(table)}`);
            highMark = high;
          }
          const where = [];
          const params = [];
          if (past?.after != null) { where.push(`${myIdent(past.column)} >= ?`); params.push(past.after); }
          if (past?.before != null) { where.push(`${myIdent(past.column)} < ?`); params.push(past.before); }
          const text = `select ${columns.map(mySelected).join(", ")} from ${myIdent(table)}${where.length ? " where " + where.join(" and ") : ""}`;
          // Streamed: the server sends the result as it is read, held back by the socket.
          const stream = c.query({ sql: text, rowsAsArray: true, values: params }).stream({ highWaterMark: fetchRows });
          let batch = [];
          let rows = 0;
          for await (const row of stream) {
            batch.push(row);
            if (batch.length >= fetchRows) { rows += batch.length; yield batch; batch = []; }
          }
          if (batch.length) { rows += batch.length; yield batch; }
          await p.query("commit");
          ended = true;
          summary = { rows, at, highMark };
        } finally {
          if (!ended) await p.query("rollback").catch(() => {});
        }
      }
      return { chunks: { [Symbol.asyncIterator]: chunks }, summary: () => summary };
    },
    async close() { await conn?.promise().end().catch(() => {}); conn = undefined; },
  };
}

// ---------------- SQL Server ----------------
const msIdent = (n) => "[" + n.replaceAll("]", "]]") + "]";

/** The SELECT expression of a column, as text, by its SQL Server type. */
export function msSelected(col) {
  const raw = msIdent(col.name);
  // Postgres holds microseconds and rounds a 7th digit (9999-12-31 23:59:59.9999999 became year
  // 10000): the 100 ns are cut on the source, so the text is the value truncated, never rounded.
  const n = ["datetime2", "datetimeoffset", "time"].includes(col.type)
    ? `dateadd(nanosecond, -(datepart(nanosecond, ${raw}) % 1000), ${raw})`
    : raw;
  switch (col.type) {
    case "bit": return `cast(${n} as char(1))`;
    case "decimal": case "numeric": return `cast(${n} as varchar(50))`;
    case "money": case "smallmoney": return `convert(varchar(30), ${n}, 2)`;
    case "bigint": case "int": case "smallint": case "tinyint": return `cast(${n} as varchar(20))`;
    case "float": return `convert(varchar(30), ${n}, 3)`;
    case "real": return `convert(varchar(30), ${n}, 3)`;
    case "datetime2": case "datetime": case "smalldatetime":
      return col.zone && col.zone !== "UTC"
        ? `convert(varchar(33), ${n} at time zone ${"'" + col.zone.replaceAll("'", "''") + "'"} at time zone 'UTC', 126)`
        : `convert(varchar(27), ${n}, 126)`;
    case "datetimeoffset": return `convert(varchar(34), ${n}, 127)`;
    case "date": return `convert(varchar(10), ${n}, 23)`;
    case "time": return `cast(${n} as varchar(16))`;
    case "uniqueidentifier": return `cast(${n} as char(36))`;
    case "xml": return `cast(${n} as nvarchar(max))`;
    case "varbinary": case "binary": case "image": return `convert(varchar(max), cast(${n} as varbinary(max)), 2)`;
    case "timestamp": case "rowversion": return `cast(cast(${n} as bigint) as varchar(20))`;
    case "sql_variant": return `cast(${n} as nvarchar(4000))`;
    case "hierarchyid": case "geography": case "geometry": return `${n}.ToString()`;
    default: return n; // char, varchar, nchar, nvarchar, text, ntext
  }
}

export function openMssqlReader(source, { fetchRows = FETCH_ROWS, isolation = "auto" } = {}) {
  let conn;
  const open = () =>
    conn ??
    (conn = new Promise((resolve, reject) => {
      const c = new tedious.Connection({
        server: source.host,
        options: {
          port: source.port,
          database: source.database,
          encrypt: source.encrypt ?? true,
          trustServerCertificate: source.trustServerCertificate ?? false,
          appName: "volvel-extract",
          connectTimeout: 10_000,
          requestTimeout: STATEMENT_MS,
          rowCollectionOnRequestCompletion: false,
          useColumnNames: false,
          readOnlyIntent: true,
        },
        authentication: { type: "default", options: { userName: source.user, password: source.password } },
      });
      c.on("error", () => {});
      c.connect((err) => (err ? reject(err) : resolve(c)));
    }));
  const exec = async (text, onRow) => {
    const c = await open();
    return new Promise((resolve, reject) => {
      const rows = [];
      const r = new tedious.Request(text, (err) => (err ? reject(err) : resolve(rows)));
      r.on("row", (cols) => { const v = cols.map((x) => x.value); onRow ? onRow(v, r) : rows.push(v); });
      c.execSqlBatch(r);
    });
  };
  const exec1 = (t) => exec(t);
  return {
    exec: exec1,
    async isolation() {
      const [[si, rcsi]] = await exec(
        "select snapshot_isolation_state, cast(is_read_committed_snapshot_on as int) from sys.databases where database_id = db_id()",
      );
      return si === 1 ? "snapshot" : rcsi === 1 ? "read committed snapshot" : "read committed";
    },
    async describe(tables) {
      return exec(`select c.table_name, c.column_name, c.data_type, c.is_nullable from information_schema.columns c
        where c.table_schema = '${source.schema ?? "dbo"}' order by c.table_name, c.ordinal_position`);
    },
    read(table, columns, opts = {}) {
      let summary;
      const self = this;
      async function* chunks() {
        const c = await open();
        const used = isolation === "auto" ? await self.isolation() : isolation;
        const level = used === "snapshot" ? "snapshot" : "read committed";
        await exec(`set transaction isolation level ${level}; set lock_timeout 30000; set deadlock_priority low; begin transaction`);
        let ended = false;
        try {
          const [[at]] = await exec("select convert(varchar(34), sysutcdatetime(), 126)");
          let highMark = null;
          const past = opts.past;
          const from = `${msIdent(source.schema ?? "dbo")}.${msIdent(table)}`;
          if (past) {
            const col = columns.find((x) => x.name === past.column) ?? { name: past.column, type: "datetime2" };
            [[highMark]] = await exec(`select ${msSelected({ ...col, name: "m" })} from (select max(${msIdent(past.column)}) as m from ${from}) x`);
          }
          const where = [];
          const lit = (v) => "'" + String(v).replaceAll("'", "''") + "'";
          if (past?.after != null) where.push(`${msIdent(past.column)} >= ${lit(past.after)}`);
          if (past?.before != null) where.push(`${msIdent(past.column)} < ${lit(past.before)}`);
          const text = `select ${columns.map(msSelected).join(", ")} from ${from}${where.length ? " where " + where.join(" and ") : ""}`;
          // Rows arrive as events; the request is paused while a full batch waits to be taken.
          const queue = [];
          let batch = [];
          let done = false;
          let failed;
          let wake;
          const req = new tedious.Request(text, (err) => { failed = err; done = true; if (batch.length) queue.push(batch); batch = []; wake?.(); });
          req.on("row", (cols) => {
            batch.push(cols.map((x) => x.value));
            if (batch.length >= fetchRows) { queue.push(batch); batch = []; if (queue.length >= 2) req.pause(); wake?.(); }
          });
          c.execSqlBatch(req);
          let rows = 0;
          for (;;) {
            if (queue.length) {
              const b = queue.shift();
              if (queue.length < 2) req.resume();
              rows += b.length;
              yield b;
              continue;
            }
            if (done) break;
            await new Promise((r) => (wake = r));
            wake = undefined;
          }
          if (failed) throw failed;
          await exec("commit");
          ended = true;
          summary = { rows, at, highMark, isolation: used };
        } finally {
          if (!ended) await exec("if @@trancount > 0 rollback").catch(() => {});
        }
      }
      return { chunks: { [Symbol.asyncIterator]: chunks }, summary: () => summary };
    },
    async close() { if (conn) (await conn).close(); conn = undefined; },
  };
}
