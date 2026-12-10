---
"@volvel/sdk": patch
---

### For tenant developers

- **Everything about a model's column is on its row.** The model editor's Columns tab is a table
  with a row for each column: its type (from the SQL), what it holds (edited in the cell), how a
  row is shown (one choice across the rows, text columns only), whether rows are looked up fast
  by it, its tests and whether a rule of Access uses it. "4 of 5 described" says how many are
  described.
- **Look up fast is a checkbox per column.** It writes a one-column index in `indexes`. The key's
  columns are always indexed, and an index of several columns in the file is shown read only
  ("set in the file").
- **A column's tests are on its row too.** Its Not empty, Unique, One of and Points to tests show
  as chips with their last result, and **+ Test** on the row offers only the kinds that fit the
  column. They are the same tests as the Tests tab's.
- **A `uuid` column's type sets the table it points to** (`references`), from a menu that offers
  only tables a column may point to. A column the file still describes that the SQL no longer
  gives is struck through, with **Remove**.
