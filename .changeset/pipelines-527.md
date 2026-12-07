---
"@volvel/sdk": minor
---

### For tenant developers

- **Make an extract in the console.** **New model** offers **Extract from a data source**. Choose
  one of the workspace's data sources and one of its tables, and the model is made with the
  table's columns. In the model editor an extract shows its source, its table and its columns in
  place of SQL. Tick the columns to copy, rename them, and give a time zone to a timestamp that
  has none. `id`, `created_at` and `updated_at` start under other names, since Volvel adds columns
  of those names.
- **A worker reads the source for the editor.** The instance never connects to a data source.
  **Read the tables** asks a worker of the source's pool for its tables and columns, and the
  editor says when they were read. **Preview** has a worker read the first 20 rows, as the
  extract will, and writes nothing. When no worker answers in 30 seconds, or the source refuses
  the password, or a table is gone, the editor says so and links to where it can be fixed.
- **An extract says what it copies.** Its sentence reads "Copies the whole table each run…", and
  for a copy of only new rows the editor says that a row deleted at the source stays until a full
  refresh. An extract offers no **When a table it reads changes**: a data source does not say
  when its tables change.
- **The pipeline graph draws the source's table** as a card before the extract, with **Open the
  data source**. A data source's page lists **Models that copy it**, or links to **Make an
  extract**.
- The data source's page and the extract editor share one list of tables, with a search field
  from 8 tables.

### For operators

- The audit log has two new actions: `data_source.described` when someone asks a worker to read
  a source's tables, and `data_source.sampled` when someone previews an extract. Neither holds
  the rows read. A task's own answer (`GET …/tasks/:id`) no longer includes a preview's rows.
