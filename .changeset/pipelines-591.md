---
"@volvel/sdk": minor
---

### For tenant developers

- **SQL Server sources are read.** A data source declared with `connector: sqlserver` and set up
  with a SQL login is tested, browsed and copied by extracts, as a PostgreSQL source is. SQL Server
  2017 and later. Its tables and rows show under **Data** › **Data sources**, with searches, sorts
  and totals by day, week, month and year giving the answers Postgres gives on the same rows. It is
  read-only in this version: its page says "SQL Server sources are read-only in this version.", and
  a write through the API is refused with `source_read_only`.
- **An extract reads SQL Server in one snapshot when the database allows it.** When the database
  does not allow snapshot isolation, the extract reads row by row (read committed), and the run's
  page, `volvel run` and the source's page say so, with the statement to ask its administrator
  for: `ALTER DATABASE [<database>] SET ALLOW_SNAPSHOT_ISOLATION ON`. `snapshot.isolation` in a
  pipeline run's answer says which way a run read.
- **SQL Server's values arrive exactly.** `decimal` and `money` keep every digit, `bigint` every
  digit, `bit` is a boolean, a `uniqueidentifier` is a UUID, and a `datetime2` or
  `datetimeoffset` keeps the microsecond (its seventh digit is cut, never rounded). A time without
  a zone is read in the extract's `zones` the way Postgres reads one: an hour that happens twice
  is the later, an hour that is skipped is moved forward. Types with no equal in Volvel (`xml`,
  `time`, `sql_variant`, `hierarchyid`, spatial types) arrive as their text; binary columns are
  left out of extracts.
- **A refused sign-in says why**: a wrong login or password, a database that does not exist or the
  login may not open, a certificate that could not be checked, a server not reached at its port.

### For operators

- **Workers read SQL Server.** A 0.12 worker names SQL Server among the databases it reads, and is
  given SQL Server reads; it loads SQL Server's driver only for them. A worker older than 0.12 is
  not given them, and the run says to upgrade it.
- **A SQL Server only your workers can reach is read through them.** Set up with **Reached by**:
  **Workers only** (and a pool, if not the default), its Test, health check and tables go through a
  worker of that pool, and Volvel itself never connects to it, as with PostgreSQL and MySQL.
- **Give the login read access only.** A login in `db_datareader` of the source's database is all
  an extract and the source's page need. Allowing snapshot isolation on the database
  (`ALLOW_SNAPSHOT_ISOLATION ON`) lets each extract read one moment of it.
