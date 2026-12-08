---
"@volvel/sdk": minor
---

### For tenant developers

- **A data source's tables keep a history.** Each time a worker reads a source's table (at a
  deploy, at each extract run, every 6 hours for the tables extracts copy, and when someone asks
  to read it again) Volvel keeps a new version when the table changed: a column added, dropped or
  retyped, a column that may now be empty, a new key, the table gone or back. A read that finds
  nothing new keeps nothing. `GET …/data-source-schemas/<source>` and `volvel sources <source>`
  show each table's columns as last read and its changes, newest first.
- **A change that would break an extract is found before its run fails.** When a column an
  extract copies is gone or now holds another kind of value, Volvel checks the SQL models
  downstream against the changed table and names the ones that break, in Postgres's own words.
  The finding is sent once through the workspace's failure alert, and shows in the editor of the
  extract and of each model it breaks, and in the deploy review. A widening the table already holds,
  such as `integer` to `bigint` or `varchar(40)` to `varchar(80)`, is shown in the history as a
  note and breaks nothing. Deploying the extract again takes the change and closes the finding.
- **`volvel sources`** lists the workspace's data sources and the changes found in them, and
  `volvel sources read <source> [--table <name>]` asks a worker to read again and waits for it.

### For operators

- **`SOURCE_SCHEMA_READ_HOURS`** (default 6) sets how often the tables extracts copy are read
  again. Each read is one task per data source, on its workers, and two catalog statements on the
  source. Versions are kept for 400 days, and at least the last 20 of each table.
