---
"@volvel/sdk": patch
---

### For operators

- **An export now has every column of a table that has a column named `t`.** Before, the file of
  such a table had only the values of that one column, and the export did not say so. An import of
  the file then failed with an internal server error. If a tenant has a table with a column named
  `t`, make a new export of the tenant. Do this before you delete the tenant, because Volvel cannot
  get the other columns back from the old file.
- **An export and an import now check that the rows of your tables have all their columns.** If a
  column is missing, the export fails. The import refuses such a file, names the table, and writes
  nothing.

### For tenant developers

- **A deploy that Volvel refuses because of a merge key named `r` now says why.** The model merges
  on the column `r`, and rows of its table already have the same value in it. Before, the deploy
  failed with an internal server error.
