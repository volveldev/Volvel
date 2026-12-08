---
"@volvel/sdk": minor
---

### For tenant developers

- **A data source's page says what the source is, what reads it, and how its last copy went.**
  Beside its name, Data › Data sources › a source now shows its state and its last copy (when, how
  it ended, and which extract, a link to the run). **More about it** opens the rest: its kind of
  database and whether it is kept in the repository or the console, where it points with whether
  the connection is encrypted, and whether this instance or the workers of a pool reach it. Its
  rows keep their place at the top; a read-only table says why under them, by the count, and the
  link back to the list is the breadcrumb's **Data sources**.
- **Each table has Rows, Schema and history, and Extracts.** Schema and history shows the table's
  columns as a worker last read them, with the type each becomes, when it was read and what asked,
  a button to read that table again, and each change found in it, newest first. Extracts lists the
  extracts that copy it and the source's other tables: what starts each, its last copy (rows read
  and written, the window it read, whether the read was one moment), why it failed, and how many
  models are downstream, which opens the pipeline graph there. The view and the table are in the
  address, so a reload, Back or a shared link opens the same place.
- **A change in a source that breaks an extract is said on the source's page**, at the top and on
  the table, in the same words as the extract's and the model's editors and the pipeline graph,
  with the extract and the models it breaks to open. The Data sources list marks such a source, and
  names every source's kind of database, PostgreSQL included.
- `GET …/models/status` gives, for an extract's last run, the source rows it read and how
  (`snapshot`), and for an incremental model's last run the window it read (`window`).
- **Used by, on the Data sources list, counts the extracts that copy a source.** It used to say
  "Nothing deployed uses it" for a source only extracts read. `GET …/references?kind=data_source`
  now lists each extract as a model that copies one of the source's tables.
- **An empty cell in a table's rows is readable.** The word "empty" in a cell with no value was
  too faint to read against the page; it is now as strong as the other quiet text.
