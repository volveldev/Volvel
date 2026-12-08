# Decision 0023: one connector interface for data sources, how MySQL and SQL Server are read, and a row dialect designed for writes

Status: **accepted**, 2026-12-07. The owner accepts it with every recommendation and default as written. See "Owner's decision" at the end.

Note, 2026-12-07: the owner decided 0.13.0 is not built. The write half in §7 stays designed, not built; it is built only when a client project needs it (#415). Where this record says "0.13", read "not planned".
Date: 2026-12-07.
Prompted by: #582, part of 0.12.0 (#414).
Builds on: decision 0018 (an extract reads its data source on the tenant's worker), 0019 §9 (incremental extracts), 0016 (landing), 0012 (the platform writes). Keeps them: values travel as text, the platform casts them, a read is one moment where the source allows one.

## Summary

Today a data source is Postgres in six places: the kind (`connector: { const: "postgres" }`), the binding's config, the control plane's pool, the worker's reader, the type map keyed by `typname`, and the row layer's SQL. 0.12 adds MySQL and SQL Server, read-only. 0.13 adds their writes.

1. **A source connector is a description in `@volvel/manifest`**, one for each of `postgres`, `mysql` and `sqlserver`: its name and title, its default port and schema, its binding's config schema, its TLS levels, the sign-ins it takes, its type map, and the SQL that turns each of its types into text. The kind, the SDK, the CLI's checks, the binding route, the served source and the worker all read it. The set is closed: the platform's, not a tenant's.
2. **Engine code lives where the engine is spoken**: the worker has one `SourceReader` per connector, loaded only when a task needs it; `@volvel/db` opens a Kysely of the right dialect for the control plane; the row layer calls a **dialect** for every piece of SQL that differs.
3. **Drivers**: `mysql2` for MySQL and `tedious` for SQL Server, both pure JavaScript and MIT. On the control plane, Kysely's own `MysqlDialect` and `MssqlDialect` (tedious with `tarn`).
4. **Every value leaves the source as text.** MySQL's text protocol already sends the server's own text, read with a `typeCast` that never makes a `Date` or a number. tedious has no such option and gives `decimal` and `money` as JavaScript numbers and `datetime2` as a `Date`, so the SQL Server reader writes the text in its SELECT. Measured on 1,000,001 rows of each: every value round-trips exactly.
5. **One moment.** MySQL: `repeatable read` and `start transaction with consistent snapshot, read only`, InnoDB only. SQL Server: `snapshot` isolation where the database allows it; where only `read_committed_snapshot` is on, one statement for the rows, bounded by a high mark read first; otherwise `read committed`, which the run record and the source page say. Measured: snapshot and read committed snapshot landed the exact sum while 750 to 1,262 writes ran; plain read committed landed a sum 193.5 too high and 243 rows too many.
6. **A time without a time zone, read in a zone (`zones:`), is turned into a moment on the worker**, with the same IANA zone names and the same rule for a time that happens twice or never as Postgres, not with the source's `CONVERT_TZ` or `AT TIME ZONE`. Measured: the three engines give three different answers on daylight-saving days.
7. **The row layer gets a dialect designed for writes.** Its read half is built in 0.12 and measured equal to Postgres on both engines. Its write half (insert, update, delete, generated keys, read-back, upserts, conversion on write) is designed here and built in 0.13. Postgres's dialect is today's SQL, moved and not changed: the row layer's existing tests must pass untouched.
8. **Workers say which connectors they read.** A task that reads a source carries its connector, and only a worker that names it may claim it. A worker that says nothing reads Postgres only.

## Context

| Fact | Evidence |
| --- | --- |
| The kind takes only Postgres | `packages/manifest/src/kinds.ts:2335-2338` |
| The binding's config is Postgres-shaped, port 5432 assumed | `apps/control-plane/src/kernel/data/sources.ts:18-41`, `:50-57`; `sourceReach` `:162-176` |
| The control plane's pool is `pg`, 4 connections, 15 s | `packages/db/src/external.ts:43-63` |
| The reader refuses any other connector, and its comment expects 0.12's readers | `packages/worker/src/source.ts:12`, `:233-235` |
| The type map is keyed by Postgres's `typname` | `packages/manifest/src/source-types.ts:50`, `:107` |
| The row layer writes Postgres SQL: `ilike`, `= any(…::text[])`, `date_trunc(…, 'UTC')`, `::jsonb`, `returning`, `nulls last`, `group by 1` | `apps/control-plane/src/kernel/data/rows.ts:640`, `:656`, `:1021`, `:1243`, `:1294`, `:818`, `:1107` |
| A worker claims any task of its pool, by kind only | `apps/control-plane/src/kernel/execution/tasks.ts:178-199` |
| "Connector" already names a kind: an adapter a connection uses | `packages/sdk/src/index.ts:599-656`; `kernel/execution/connectors.ts` |
| SQL queries read views of workspace tables only; a source is read through the row layer | decision 0003; `kernel/data/query/inputs.ts:629` |

### What was measured

On MySQL 8.4.13 and SQL Server 2022 (16.0.4315) Developer, on the shared containers, with throwaway readers on the `SourceReader` interface landing in Postgres 18 by `COPY` (the 0.11 path without the HTTP hop). Prototypes on the branch `spike/582-connectors`, never merged.

| What | MySQL | SQL Server |
| --- | --- | --- |
| 1,000,001 rows, 14–15 columns, read and landed | 8.8 s, 113,000 rows/s, 241 MB peak | 12.6 s, 79,000 rows/s, 398 MB peak |
| The read alone | 2.2 s, heap 84 MB | 9.9 s, heap 141–192 MB; 96 MB with `--max-old-space-size=128` |
| A watermark read of 49,602 rows (index range) | 0.57 s | — |
| Values round-trip (sum of `decimal(38,10)`, `bigint unsigned`, microseconds, `bit`, names with emoji, JSON, `datetimeoffset`, `uniqueidentifier`, binary) | exact, every column's hash equal | exact once the 7th digit of a time is cut on the source (below) |
| One moment, 750–1,262 writes during the read | consistent snapshot: sum equal | snapshot and read committed snapshot: sum equal; read committed: +193.5, 243 rows too many |
| Cost to the source while the snapshot was held | history list length up to 1,246 | version store up to 896 KB |
| `findRows` (filter, search, sort, page) and `aggregateRows` by day against Postgres's answers | equal | equal |
| Driver installed | `mysql2` 5.5 MB, 11 packages; loads in 48 ms, 22 MB | `tedious` 65 MB, 53 packages (47 MB of them `@azure/*`); loads in 169 ms, 39 MB |

What the defaults got wrong, found by the measurement:

- **mysql2's defaults move times by the worker's zone** (a `datetime` of 10:17:17 came back as 17:17:17Z on a worker in America/Denver) and drop microseconds, as `pg` did in 0.11.
- **tedious gives numbers and dates**: `decimal(38,10)` 22925735115.8606511886 came back as 22925735115.86065; `datetime2(7)` lost all but milliseconds; `datetimeoffset` lost its offset. Through Kysely's `MssqlDialect` too.
- **`cast(money as varchar)` keeps two decimals** (1.2345 became 1.23); `convert(varchar, x, 2)` keeps four.
- **Postgres rounds a 7th digit of a second**: `9999-12-31 23:59:59.9999999` became year 10000, and the microsecond sum was off by 999,999. Cutting the 100 ns on the source makes every value equal.
- **MySQL's zero dates** (`0000-00-00`) are refused by Postgres and stop the landing.
- **mysql2 refuses MySQL 8.4's default sign-in (`caching_sha2_password`) without TLS**, rather than fetching the server's key in the clear.
- **MySQL closes a connection whose reader stalls longer than `net_write_timeout`** (60 s by default): measured with 2 s.
- **A `MyISAM` table has no snapshot**: a second read in the same consistent-snapshot transaction saw a row added and a row changed, with no warning.
- **`utf8mb4_0900_ai_ci` is blind to accents**: a search for "n" found 110,946 rows holding "ñ"; Postgres's `ilike` found 0. `as_ci` agrees with Postgres.
- **SQL Server has no `group by` position**, and its `LIKE` treats `[` as a wildcard.
- **The three engines disagree on daylight-saving days**: 02:30 on 25 October 2026 in Paris is 01:30Z to Postgres, 00:30Z to MySQL's `CONVERT_TZ` and SQL Server's `AT TIME ZONE`; 02:30 on 29 March is 01:30Z to Postgres and 01:00Z to MySQL. SQL Server takes only Windows zone names ("Europe/Paris" is refused, error 9820), and `CONVERT_TZ` needs time zone tables a server may not have loaded. A worker-side conversion with Node's ICU data matched Postgres on all five cases tried, Paris and Sydney.
- **MySQL has no `RETURNING`** (parse error); `last_insert_id()` gives the first key of a multi-row insert, and `innodb_autoinc_lock_mode` is 2. **SQL Server refuses `OUTPUT` without `INTO` on a table with a trigger** (error 334), for `INSERT` and `MERGE` alike; `OUTPUT … INTO @t` works.

## Decision

### 1. The connector description

```ts
/** A kind of database a data source can be: the platform's, a closed set. */
type SourceConnectorName = "postgres" | "mysql" | "sqlserver";

interface SourceConnector {
  name: SourceConnectorName;
  /** As people read it: "PostgreSQL", "MySQL", "SQL Server". */
  title: string;
  defaultPort: number; // 5432, 3306, 1433
  /** The schema whose tables are offered when the binding names none; null where the database is the schema (MySQL). */
  defaultSchema: string | null; // "public", null, "dbo"
  /** The binding's config: JSON Schema, checked by the route, the CLI and the editor. */
  configSchema: object;
  /** From the weakest to the strongest: a change to a weaker one drops the stored password. */
  tls: readonly TlsLevel[];
  /** The sign-ins it takes (decision 0025 for SQL Server's). */
  signIns: readonly SignIn[]; // ["password"] for Postgres and MySQL; SQL login, Entra service principal and managed identity for SQL Server in 0.12
  /** Where a stored credential goes: compared to decide whether it is dropped (decision D10). */
  identity(config: SourceConfig): { host: string; port: number; instance?: string; user: string; tls: TlsLevel };
  /** The one type map, for this connector's described column. */
  columnType(column: DescribedSourceColumn): SourceTypeAnswer;
}
```

- **In YAML and the SDK the field stays `connector:`** (`postgres`, `mysql`, `sqlserver`). In code it is a *source connector*, never the `connector` kind.
- **The binding stores the connector and the port filled in**, so `sourceReach` and the worker host's sets need no default (today `coalesce(…, 5432)` in SQL).
- **`pointsElsewhere` becomes `identity(was) ≠ identity(now)`**: another connector, host, port, instance or user, or a weaker TLS level.
- **The served source** is `{ connector, host, port, database, schema, user, tls, password? }` plus the connector's own fields; the route's response is a union by `connector`.
- **`data_source_description`** keeps its row; its `description` gains `connector` (absent is Postgres), and each column keeps the engine's own fields (below).

### 2. Config per connector

| | Postgres (unchanged) | MySQL | SQL Server |
| --- | --- | --- | --- |
| Address | `host`, `port` 5432 | `host`, `port` 3306 | `host`, `port` 1433. **No instance name**: the SQL Server Browser answers on UDP 1434, which neither the egress guard nor the worker host's per-port sets open, and the port of a named instance is what Test asks for |
| Database | `database` | `database`: also the schema; there is no `schema` | `database` |
| Schema | `schema`, default `public` | none | `schema`, default `dbo` |
| TLS | `ssl: true` (verify) or `false` | `tls: verify` (default) or `encrypt` (certificate not checked). **No plain connection**: MySQL 8.4's default sign-in needs TLS, and the server's key is never fetched in the clear | `tls: verify` (`encrypt: true`, certificate checked, default) or `encrypt` (`trustServerCertificate: true`). `strict` (TDS 8) later |
| Sign-in | user and password | user and password | In 0.12 a SQL login, an Entra service principal and the worker's managed identity (decision 0025, #584). Kerberos in 0.13. NTLM never |

### 3. Where engine code lives

| Piece | Where | What |
| --- | --- | --- |
| Description, config schema, type map, the text-select SQL of each type, the words for each driver's errors (`sourceProblem` per connector) | `@volvel/manifest` (`source-connectors/`) | Pure: strings and schemas, no driver |
| A pool to a source | `@volvel/db`: `openExternalSource(connector, config)` | Kysely with `PostgresDialect`, `MysqlDialect` or `MssqlDialect`, and the session settings of section 5 |
| Test, the table list, health | control plane, per connector (`sourceTables` reads each engine's catalog) | For a source the instance reaches |
| Rows, widgets, query inputs, the assistant's reads | control plane, the row layer through its dialect (section 8) | For a source the instance reaches |
| Extracts, `describe-source`, the editor's preview | worker, one `SourceReader` per connector, imported only when a task needs it | tedious takes 169 ms and 39 MB to load: a Postgres extract does not pay for it |

A source only a worker reaches (#583) keeps this split: the control plane compiles the row layer's statement with the source's dialect, and the worker runs the compiled SELECT on the source and returns text. The row layer does not move to the worker.

### 4. Drivers

- **MySQL: `mysql2`** (MIT, pure JavaScript, 5.5 MB). Its text protocol sends each value as the server's text; the reader's `typeCast` returns `field.string()` for every field. Rows stream (`query().stream()`), held back by the socket.
- **SQL Server: `tedious`, directly** (MIT, pure JavaScript). Its 47 MB of `@azure/identity` and `@azure/keyvault-keys` come with it and serve the Entra sign-ins of decision 0025. Rows come as events, and the request is paused while two fetches wait. The reader sets the worker's `--max-old-space-size` for an extract task (measured: the read holds 96 MB under a 128 MB limit, 190 MB without one).
- **Control plane: Kysely's `MysqlDialect` (mysql2's pool) and `MssqlDialect` (tedious with `tarn`, MIT)**. The row layer already builds its SQL with Kysely's `sql`, so names are quoted by the dialect's compiler; what is not portable goes through the dialect.
- **Every dependency is on the licence list** (MIT, ISC, BSD-3-Clause, Apache-2.0, 0BSD).

### 5. One moment, per engine

**MySQL**

```sql
-- once connected
set session time_zone = '+00:00', session transaction_read_only = on,
  session max_execution_time = 300000, session net_write_timeout = 600, session wait_timeout = 300;
-- the read (connect attribute program_name = volvel-extract)
set transaction isolation level repeatable read;
start transaction with consistent snapshot, read only;
select date_format(utc_timestamp(6), '%Y-%m-%d %H:%i:%s.%f') as at;
select max(`by`) from `t`;                                        -- incremental only
select <each column as text> from `t` where `by` >= ? [and `by` < ?];  -- streamed, 5,000 rows a fetch
commit;
```

- `net_write_timeout` is longer than the 5-minute idle limit, so a landing that asks the reader to wait does not lose the connection.
- **A table that is not InnoDB** (`information_schema.tables.engine`) has no snapshot. Its extract runs, its run record says `isolation: none`, and the deploy review and the source page say: "`<table>` is MyISAM, which keeps no snapshot: rows written during the copy may be missed or read twice, and writes to it wait while it is read."
- **Cost**: the snapshot holds back purge: the history list grew to 1,246 with 1,262 writes during the read. It ends with the read, at most at the statement limit.

**SQL Server**

```sql
-- once connected (appName volvel-extract, readOnlyIntent, requestTimeout 5 min)
set lock_timeout 30000; set deadlock_priority low;
select snapshot_isolation_state, is_read_committed_snapshot_on from sys.databases where database_id = db_id();
-- snapshot allowed
set transaction isolation level snapshot; begin transaction;
select convert(varchar(34), sysutcdatetime(), 126);
select <as text>(max([by])) from [s].[t];
select <each column as text> from [s].[t] where [by] >= @after [and [by] < @before];
commit;
-- only read_committed_snapshot: each statement is its own moment
select <as text>(max([by])) from [s].[t];
select <each column as text> from [s].[t] where [by] >= @after and [by] <= @high [and [by] < @before];
-- neither: read committed, the same two statements
```

- **Read committed snapshot**: one statement reads one moment, so a full extract is consistent, and an incremental one is bounded by the high mark it read first: a row committed between the two statements past the mark is read next time, as a late row is.
- **Read committed**: neither holds. The extract runs (the default for this release, section "Open"), its run record says `isolation: read committed`, and the source page says what to ask the database's owner for: `alter database <db> set allow_snapshot_isolation on`. The platform never sets it.
- **Cost**: versions of rows written during the read stay in `tempdb`: 768 to 896 KB for about 750 writes. Turning `allow_snapshot_isolation` on makes every write in the database keep versions, which is why it is the owner of the database's choice.
- `model_run.snapshot` gains `isolation`: `repeatable read` (Postgres, MySQL), `snapshot`, `read committed snapshot`, `read committed`, `none`.

### 6. Watermarks and zones

- The window is decision 0019 §9's on every engine: `by >= after` (the derived table's highest less the lookback, included), and for a backfill's slice `by < before`; the high mark is `max(by)` in the same moment, or read first under read committed snapshot.
- **A time without a time zone, read in a zone** (`zones:`, UTC by default): the reader reads its wall time as text; the worker turns it into a moment with Node's IANA data, choosing for a time that happens twice or never the offset Postgres chooses. The window's bounds go the other way before they are bound. One function in `@volvel/manifest`, tested against Postgres's answers for every transition of a set of zones. The Postgres reader may keep its SQL: both give Postgres's answer.
- An integer `by` and SQL Server's `rowversion` (read as its `bigint`) need no zone; a `rowversion` is a good `by` because every write raises it. Backfill needs a date or a time, as decision 0019 §6 says.

### 7. Type maps

Values are read as text and cast by Postgres into the platform's types of decision 0018 §6. A conversion here is SQL the reader writes in its SELECT on the source, never text a person typed. Notes are the deploy review's, as in decision 0018.

**MySQL** (keyed by `data_type`, with `column_type` for `tinyint(1)`, `unsigned` and `bit(n)`)

| Source type | Column type | Read as | Note |
| --- | --- | --- | --- |
| `tinyint(1)` | `boolean` | as sent (`0`, `1`) | |
| `tinyint`, `smallint`, `mediumint`, `int`, `bigint`, `year` | `integer` | as sent | |
| `bigint unsigned` | `integer` | as sent | a value past 2^63−1 is refused at landing, with its row's key |
| `decimal`, `numeric` | `number` | as sent | `numeric`: about 15 significant digits kept |
| `float`, `double` | `number` | as sent | |
| `bit(1)` | `boolean` | `cast(x as unsigned)` | |
| `bit(n)`, n > 1 | `integer` | `cast(x as unsigned)` | |
| `char`, `varchar`, `tinytext` … `longtext` | `text` | as sent, decoded by the column's character set | |
| `enum`, `set` | `text` | as sent (a set as `a,b`) | `set`: as-text |
| `date` | `date` | `if(month(x) = 0 or dayofmonth(x) = 0, null, x)` | zero dates become empty |
| `datetime` | `timestamp` | the same, wall time | `zone`: read as UTC unless `zones:` |
| `timestamp` | `timestamp` | the same; the session is UTC | |
| `time` | `text` | as sent (it may pass 24 hours, or be negative) | as-text |
| `json` | `json` | as sent | |
| `binary`, `varbinary`, `blob` family | none | | left out, as `bytea` is |
| spatial types | `text` | `st_astext(x)` | as-text |

**SQL Server** (keyed by `type_name(system_type_id)`; an alias type is read as its base type, as a domain is)

| Source type | Column type | Read as | Note |
| --- | --- | --- | --- |
| `bit` | `boolean` | `cast(x as char(1))` | |
| `tinyint`, `smallint`, `int`, `bigint` | `integer` | `cast(x as varchar(20))` | |
| `decimal`, `numeric` | `number` | `cast(x as varchar(50))` | `numeric` |
| `money`, `smallmoney` | `number` | `convert(varchar(30), x, 2)` | |
| `float`, `real` | `number` | `convert(varchar(30), x, 3)` | |
| `char`, `varchar`, `nchar`, `nvarchar`, `text`, `ntext` | `text` | as sent | |
| `date` | `date` | `convert(varchar(10), x, 23)` | |
| `datetime2`, `datetime`, `smalldatetime` | `timestamp` | `convert(varchar(27), <x cut to µs>, 126)`, wall time | `zone`, and "kept to the microsecond" for `datetime2(7)` |
| `datetimeoffset` | `timestamp` | `convert(varchar(34), <x cut to µs>, 127)`, the moment in UTC | the offset is not kept |
| `time` | `text` | `cast(x as varchar(16))` | as-text |
| `uniqueidentifier` | `uuid` | `cast(x as char(36))` | |
| `xml` | `text` | `cast(x as nvarchar(max))` | as-text |
| `rowversion` | `integer` | `cast(cast(x as bigint) as varchar(20))` | |
| `sql_variant` | `text` | `cast(x as nvarchar(4000))` | as-text |
| `hierarchyid`, `geography`, `geometry` | `text` | `x.ToString()` | as-text |
| `binary`, `varbinary`, `image` | none | | left out |

"Cut to µs" is `dateadd(nanosecond, -(datepart(nanosecond, x) % 1000), x)`: truncated, never rounded.

- **The described column is tagged by connector.** `PostgresType` stays as it is; a MySQL column keeps `{ type, columnType, unsigned, charset }`, a SQL Server column `{ type, maxLength, precision, scale }`. `expect` compares `type` and, for MySQL, `columnType` where it changes the map (`tinyint(1)`, `unsigned`, `bit(n)`).
- **`conversionSql` stays Postgres's**: it is the suggestion a SQL model's refusal gives, and a SQL model reads derived tables in Postgres, never a MySQL or SQL Server table.

### 8. The row layer's dialect

`rows.ts` calls a dialect for everything engine-specific. Postgres's is today's SQL, moved, not changed.

```ts
interface RowDialect {
  connector: SourceConnectorName;

  // Reading (0.12)
  /** A column in a select list, as text where the platform's type needs it (`selected()` today). */
  selected(column: ColumnMeta): RawBuilder;
  /** Case-blind, accent-keeping containment: `ilike`; `like … collate utf8mb4_0900_as_ci`; `collate Latin1_General_100_CI_AS_SC_UTF8 like … escape '\'`. */
  contains(ref: RawBuilder, text: string): RawBuilder; // escapes % _ \ and, for SQL Server, [
  /** A value among a list: `= any($1::text[])`; `in (…)` elsewhere. */
  among(ref: RawBuilder, values: unknown[], type: string): RawBuilder;
  /** A sort term with empty values last: `nulls last`, or `case when x is null then 1 else 0 end, x`. */
  order(ref: RawBuilder, descending: boolean): RawBuilder;
  /** A page: `limit n offset m`; `offset m rows fetch next n rows only` (needs an order, which the key gives). */
  page(limit: number, offset: number): RawBuilder;
  /** A time compared as its whole millisecond (`compareTime`). */
  time(value: string): { from: RawBuilder; to: RawBuilder };
  /** Days, weeks (Monday), months and years at midnight UTC: `date_trunc(…, 'UTC')`; `date(x)` and kin; `dateadd(day, datediff(day, 0, x), 0)` and kin (measured equal to SQL Server 2022's `datetrunc` for day, ISO week and month on 1,000,000 rows). */
  bucket(unit: Bucket, ref: RawBuilder, type: "timestamp" | "date"): RawBuilder;
  /** `group by 1, 2` where the engine takes positions; the expressions where it does not (SQL Server). */
  groupBy(groups: { position: number; expression: RawBuilder }[]): RawBuilder;
  count(): RawBuilder; // count(*); count_big(*)
  /** A statement cut off after `ms`: `set_config('statement_timeout', …)`; a `max_execution_time` hint; the request's timeout. */
  limited<T>(ms: number, run: () => Promise<T>): Promise<T>;
  /** An engine's error in the platform's words: gone, refused, too slow, would not fit (`translate()`). */
  failure(error: unknown): "missing" | "denied" | "timeout" | "unique" | "fits" | undefined;
  /** Bound values a statement may carry: 65,535 for Postgres and MySQL, 2,100 for SQL Server. */
  maxParameters: number;

  // Writing (designed now, built in 0.13)
  /** A value as the engine takes it on write: `::jsonb`; `cast(? as json)`; typed parameters for SQL Server. */
  bound(column: ColumnMeta, value: unknown): RawBuilder;
  /** Inserts rows and gives them back as the table holds them (defaults, generated keys, triggers' changes). */
  insert(db: AnyDb, target: RowTarget, rows: Map<ColumnMeta, unknown>[]): Promise<Row[]>;
  /** Updates one row by key and gives it back, or nothing when no row the caller may see has it. */
  update(db: AnyDb, target: RowTarget, key: unknown, values: Map<ColumnMeta, unknown>): Promise<Row | undefined>;
  /** Deletes rows by key and gives back the keys deleted. */
  delete(db: AnyDb, target: RowTarget, keys: unknown[]): Promise<unknown[]>;
  /** Inserts, or updates the row a unique key already names. */
  upsert(db: AnyDb, target: RowTarget, rows: Map<ColumnMeta, unknown>[], on: ColumnMeta): Promise<Row[]>;
  /** Which source columns a person may write, by the engine's type. */
  writable(column: DescribedSourceColumn): boolean;
}
```

How each engine writes, for 0.13:

| | Postgres (today) | MySQL | SQL Server |
| --- | --- | --- | --- |
| Insert and read back | `insert … returning <select list>` | No `RETURNING`. A generated key: one row a statement, `last_insert_id()` after each. A key given: one multi-row insert. Then `select … where key in (…)` in the same transaction | `insert … output inserted.<key> into @k`, then `select … where key in (select k from @k)` in the same batch. `OUTPUT` without `INTO` is refused on a table with a trigger |
| Update | `update … returning` | `update`, then `select` by key, in one transaction; 0 rows matched is "not found" | `update … output inserted.<key> into @k`, then the select |
| Delete | `delete … returning key` | `select key … for update`, then `delete`, in one transaction | `delete … output deleted.<key> into @k` |
| Upsert | `insert … on conflict (key) do update` | `insert … as new on duplicate key update c = new.c` (not the deprecated `values()`). Allowed only where `on` is the table's only unique key: MySQL matches any of them | `merge … with (holdlock) … output inserted.<key> into @k` |
| An identity or generated column | not writable | `auto_increment`: written only when given | `identity`: never written (it would need `identity_insert`); `writable: false` |
| Conversion on write | as text, `::jsonb`, `::text[]` | `cast(? as json)`; a moment as UTC wall text; boolean as `1`/`0` | parameters typed from the column (`nvarchar` against a `varchar` key loses its index); a moment as UTC wall text; `datetimeoffset` with `Z` |
| A table with no single key | rows can be added, not changed (today) | the same; an added row is given back as written, with the columns it did not set empty | the same |

### 9. Workers say which connectors they read

- `POST /worker/claim` takes `connectors: string[]` beside `kinds` (`routes/worker.ts:323-329`). A worker names the connectors whose driver it has. **A worker that says nothing reads Postgres only**: a 0.11 worker's reader refuses any other (`source.ts:233`).
- The `worker` row keeps what its worker last said; the `task` row gets `connector text`, set for `extract` and `describe-source` (and #583's kinds); `takeTask` adds `and (connector is null or connector = any(<the worker's>))`.
- **While no worker reads it**, the task waits as any task does (10 minutes for an extract). When it is queued and no worker of its pool seen in the last minute names its connector, the run says so at once, and on expiry the words are the connector's: "No worker of the pool `clinic` reads SQL Server. Workers read it from 0.12: update the worker."

### 10. Where each read happens

Confirmed for MySQL and SQL Server as for Postgres: for a source the instance reaches, Test, the table list, health, rows, widgets, query inputs and the assistant's reads on the control plane through the egress guard; extracts, `describe-source` and the preview on the worker. A source only a worker reaches is #583's.

## Consequences

- One description per connector: a fourth engine is a description, a reader and a dialect, and nothing else changes.
- The worker gains `mysql2` and `tedious`; the control plane gains them and `tarn`. The slim worker image (#596) carries about 70 MB more, most of it Azure's sign-in libraries.
- SQL Server's reader writes a conversion for every column, so its SQL is longer than its table; the read is about 40% slower than MySQL's for the same rows.
- A read on SQL Server without snapshot isolation is not one moment, and says so: the owner of the database decides.
- Time zones of `zones:` are converted by the platform's code, not the source's, so every engine gives the answer a Postgres source gives.
- The row layer's write half is designed before it is built: 0.13 fills in `insert`, `update`, `delete` and `upsert` for MySQL and SQL Server without changing their callers.

## Rejected

| Alternative | Why not |
| --- | --- |
| The `mysql` package | Unmaintained; no `caching_sha2_password`, MySQL 8.4's default |
| The `mariadb` connector | LGPL-2.1, not on the licence list |
| `msnodesqlv8` (ODBC) | Native: needs Microsoft's ODBC driver in the image, and a native build |
| `mssql` over tedious on the worker | A pool and a second layer of types a reader of one connection does not need |
| tedious's own value types | Measured: decimals, `money` and times lose digits, `datetimeoffset` its offset |
| Converting values on the platform's side for SQL Server | The driver has already turned them into numbers and dates by then |
| The source's `CONVERT_TZ` and `AT TIME ZONE` for `zones:` | Three engines, three answers on daylight-saving days; SQL Server wants Windows names; MySQL may have no zone tables |
| `datetime2(6)` in the SELECT | It rounds, as Postgres does: the last value of year 9999 still becomes year 10000 |
| `utf8mb4_0900_ai_ci` (MySQL's default) for search | Blind to accents, unlike `ilike` |
| A SQL Server instance name | Needs UDP 1434 to the SQL Server Browser, which no guard opens |
| A plain (no TLS) MySQL connection | MySQL 8.4's default sign-in needs TLS or a key fetched in the clear |
| Paging a SQL Server read in keyset pages, each its own statement, when snapshot is off | Each page is its own moment, as one statement under read committed snapshot already is, and a table with no key cannot be paged |
| The row layer on the worker, for sources only it reaches | Two places would compile filters and rules; compiling on the control plane and running on the worker keeps one |
| Source connectors a tenant writes (`defineConnector` for data sources) | The platform must read exact text and write with its own SQL (decision 0012); a tenant's code would hold both |

## Open for the owner

1. **The defaults of #414, as this record changes them**: `connector` stored on the binding with the port filled in; workers say their connectors, silence meaning Postgres; MySQL consistent snapshot (InnoDB; MyISAM read with a warning); SQL Server snapshot, else read committed snapshot, else read committed with a warning; ADR 0018's type policy, with `bit(1)` and `tinyint(1)` as booleans. Recommended: accept.
2. **SQL Server without any snapshot option**: run the extract with the warning (recommended), or refuse it until the database's owner turns snapshot isolation on.
3. **`zones:` converted on the worker**, with Postgres's rule, not by the source (recommended).
4. **`bigint unsigned` as `integer`** (recommended: a key fits; a value past 2^63−1 is refused with its row) or as `number` (always lands, loses digits past 15).
5. **No SQL Server instance name, and no plain MySQL connection** (recommended). An optional CA certificate on all three bindings, for a server whose certificate a private authority signed (recommended, in #598).
6. **The values**: `postgres`, `mysql`, `sqlserver` (recommended over `mssql`).
7. **What is supported**: MySQL 8.4 and later and SQL Server 2017 and later (the dialect avoids `DATETRUNC`, which is 2022's), tested on MySQL 8.4 and SQL Server 2022. MariaDB is not claimed in 0.12 (it has `RETURNING` and stores JSON as text). Recommended.

## Owner's decision (2026-12-07)

The owner accepted this record as written ("Accept all"), with every recommendation of "Open for the owner" and every default of #414 as section 5, 6 and 7 change them:

- Connectors `postgres`, `mysql` and `sqlserver`, a closed set; `mysql2` and `tedious` loaded only by the task that needs them; Kysely's `MysqlDialect` and `MssqlDialect` on the control plane.
- Every value read as text, SQL Server's written in the SELECT.
- Workers say which connectors they read; a worker that says nothing reads Postgres only.
- The row layer's dialect with its write half designed now; MySQL and SQL Server writes built in 0.13.
- A MyISAM table, and a SQL Server database with no snapshot option, are read with a warning, not refused.
- `zones:` converted on the worker, by Postgres's rule.
- `bigint unsigned` becomes `integer`.
- No SQL Server instance names, no plain MySQL connection, and an optional CA certificate on every binding.
- MySQL 8.4 and later and SQL Server 2017 and later are supported; MariaDB is not claimed.

SQL Server's sign-ins follow decision 0025: SQL logins, an Entra service principal and the worker's managed identity in 0.12, Kerberos in 0.13, NTLM never.
