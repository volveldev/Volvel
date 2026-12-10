---
"@volvel/sdk": patch
---

### For tenant developers

- **A "Points to" test names the table's key, not always `id`.** On a model's Tests and Columns
  tabs, choosing the table a column points to fills in **By its column** with that table's key: a
  derived table's merge or history key, or a table's unique column of the same type as the column
  (a text `clinic` points to a unique `code`), and `id` for a uuid. **By its column** is picked
  from the table's columns, each key and unique column marked. A column that is not a key or
  unique is said before the test is added: a value may match more than one row. A model not
  deployed yet has no columns to pick from; its column is typed, as before. The Columns tab's
  `+ Test` now offers Points to on the same columns the Tests tab does: text and number columns
  too, not only uuid ones.
- `GET …/queries/schema` says which columns are unique (`unique: true`), and a derived table's
  `key` when its model merges or keeps a history.
