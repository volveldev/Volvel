---
"@volvel/sdk": patch
---

### For tenant developers

- **A data source's tables say about how many rows they hold, and how best to copy them.** The
  list of a source's tables, on its page and in the extract editor, says "About 3,207 rows", the
  table's key and its `updated_at` column. The count is the database's own estimate, never a
  count of the rows: a table the database has not counted yet says so. When a table has a key and
  an `updated_at` column (or `modified_at`, `last_modified`, `changed_at`, `updatedAt`, or one
  MySQL sets on update), copying it suits "only changed rows", and Volvel says why; otherwise
  "the whole table", saying what is missing. `volvel sources <path>` prints both, and `--json` and
  the API carry `rows`, `changes` and `suggestion`. For a source only workers reach, the counts are
  as of the worker's last read, and a worker from before 0.12.2 gives none.
