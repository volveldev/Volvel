---
title: Data source kinds and types
description: "The settings each kind of data source takes (PostgreSQL, MySQL, SQL Server), who reaches it, and what each of its column types becomes in a table of the workspace."
subjects: [data-sources, postgres, mysql, sqlserver, models]
---

A data source is declared with its kind, its `connector`, and connected in each workspace with a binding: where the database is, how Volvel signs in, and who reaches it. The address and the password are never in the repository. The screens are described in [Data sources](../screens/data/data-sources).

## The kinds

| Kind | `connector` | Versions | Written by Volvel |
| --- | --- | --- | --- |
| PostgreSQL | `postgres` | Any the instance's driver reaches | Yes: rows can be added, changed and deleted on its page, by scripts and by widgets, when its user may |
| MySQL | `mysql` | MySQL 8.4 and later | No. "Volvel reads MySQL sources and does not write to them." A write through the API is refused with `409 source_read_only` |
| SQL Server | `sqlserver` | SQL Server 2017 and later, Azure SQL Database and Azure SQL Managed Instance | No, in the same words |

A source reached by workers only is read-only whatever its kind.

## The binding's settings

`PUT …/data-source-bindings/<path>` takes `config`, the secret as `password`, and `reach` and `pool`. `volvel sources bind` takes the same as flags.

| Setting | PostgreSQL | MySQL | SQL Server |
| --- | --- | --- | --- |
| `host` | Required | Required | Required. A named instance is reached by its own port |
| `port` | 5432 | 3306 | 1433 |
| `database` | Required, up to 63 characters | Required, up to 64. It is also the schema whose tables are offered | Required, up to 128 |
| `schema` | `public` | Not taken | `dbo` |
| `user` | Required, up to 63 characters | Required, up to 32 | In `signIn` |
| `signIn` | Not taken | Not taken | `{ "kind": "sql-login", "user": … }`, or an Entra sign-in: see [SQL Server with Microsoft Entra ID](../screens/data/data-sources#sql-server-with-microsoft-entra-id) |
| Encryption | `ssl`: `true` checks the certificate, `false` is not encrypted | `tls`: `verify` checks the certificate, `encrypt` does not. Never unencrypted | `tls`, as MySQL's |

| Setting | What it is |
| --- | --- |
| `reach` | `instance` (the default): Volvel connects to the database itself, behind the instance's `EGRESS_ALLOW`. `workers`: only a worker of the source's pool reaches it. Volvel then never connects to it: its tables, rows, **Test**, health, widgets' and the assistant's reads go through that worker, and it is read-only. |
| `pool` | The workers that read it in this workspace: lowercase letters, digits and dashes, not `default`. Empty: the declaration's `worker:`, else the default pool. An extract is always read by a worker of this pool. |

Changing the host, the port, the user, the way of signing in, or weakening encryption drops the stored secret. See [Data sources](../screens/data/data-sources#change).

## What a column becomes

An extract copies a source's table into a table of the workspace, and a column's type there comes from its type at the source. A note in the deploy review says when something is lost or changed on the way. A type marked "left out" is not copied, and the deploy review says so.

| Becomes | PostgreSQL | MySQL | SQL Server |
| --- | --- | --- | --- |
| `integer` | `int2`, `int4`, `int8` | `tinyint` (but `tinyint(1)`), `smallint`, `mediumint`, `int`, `bigint`, `year`, `bit(n)` past 1 | `tinyint`, `smallint`, `int`, `bigint`, `rowversion` (as its number) |
| `number` | `float4`, `float8`, `numeric`, `money` | `float`, `double`, `decimal` | `float`, `real`, `decimal`, `numeric`, `money`, `smallmoney` |
| `text` | `text`, `varchar`, `char`, `citext`, an enum | `char`, `varchar`, the `text` types, `enum`, `set`, `time` | `char`, `varchar`, `nchar`, `nvarchar`, `text`, `ntext`, `time`, `xml` |
| `boolean` | `bool` | `tinyint(1)`, `bit(1)` | `bit` |
| `timestamp`, a moment | `timestamptz` | `timestamp` | `datetimeoffset` |
| `timestamp`, from a time without a zone | `timestamp` | `datetime` | `datetime2`, `datetime`, `smalldatetime` |
| `date` | `date` | `date` | `date` |
| `json` | `json`, `jsonb`, an array | `json` | Not offered |
| `uuid` | `uuid` | Not offered | `uniqueidentifier` |
| Left out | `bytea` | `binary`, `varbinary`, the `blob` types, `vector` | `binary`, `varbinary`, `image` |
| Kept as its text | Any other type | Spatial types, as their text, and any other | `geography`, `geometry`, `hierarchyid`, `sql_variant`, and any other |

The deploy review's notes:

- **A `numeric` or `decimal`** is kept as a number: about 15 significant digits are kept.
- **A time without a time zone** is read as UTC unless the extract names its zone under `extract.zones`, such as `updated_at: America/Chicago`. The extract editor offers **Time zone of <column>** for each such column, of every kind. A MySQL `timestamp` and a SQL Server `datetimeoffset` are moments already, and take no zone.
- **A MySQL zero date** (`0000-00-00`) is read as empty, in a `date`, a `datetime` or a `timestamp`.
- **A MySQL `bigint unsigned`** past 9223372036854775807 is refused when it lands, naming its row's key.
- **A SQL Server `datetime2(7)`** is kept to the microsecond.
- **A SQL Server alias type** (`create type … from …`) is read as the type it was made from. A type made in .NET is left out, and the review names its column.

## Text in filters and pages

A filter compares text by the rules of the source's own column, its collation. So "equals `a`" on a MySQL column can also find `A` and `á`, as it does in the source's own tools.

A script that reads a table part by part with its own filter, such as "`code` more than the last code", must sort by that same column. The column must be the table's key, or have no value two times. If two rows hold the same value and a part ends between them, the script misses the second row.

## One moment per read

An extract's run reads its table as one moment of the source, when the source allows it, and the run's page says which: `snapshot.isolation`.

| Kind | How a run reads | When it cannot |
| --- | --- | --- |
| PostgreSQL | A read-only transaction, `repeatable read` | |
| MySQL | `start transaction with consistent snapshot, read only`, `repeatable read`, in UTC | A table that is not InnoDB, such as MyISAM, keeps no snapshot: the run's record says `isolation: none`, and rows written during the copy may be missed or read twice |
| SQL Server | `snapshot`, when the database allows snapshot reads | Otherwise `read committed snapshot` (each statement is its own moment) or `read committed`, and the source's page and the run say "This database does not allow snapshot reads, so a copy may mix rows changed during it. Ask its administrator to allow them: ALTER DATABASE [<database>] SET ALLOW_SNAPSHOT_ISOLATION ON." |

## Related

- [Connect a MySQL or SQL Server database as a data source](../../how-to/queries/connect-a-mysql-or-sql-server-database)
- [Read a source only your own workers reach](../../how-to/queries/read-a-source-only-workers-reach)
- [Data source schema history](data-source-schema-history)
- [How a data source is read](../../explanation/queries/how-a-data-source-is-read)
- [Models in detail](../../../develop/reference/pipelines/models-in-detail): `extract`, `zones` and `columns`.
