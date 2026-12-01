---
"@volvel/sdk": patch
---

### For tenant developers

- **Rows can be grouped by a reference.** In a List or a Table, **Group rows by** now offers a column that points to another table, such as a visit's `clinic`, and `config.groupRows.column` takes one. Each group is headed by the name of the row it points to ("Northside"), the groups come in the order of those names (**A to Z** or **Z to A**), and each says how many rows it has across every page. Rows that point to no row, or to one the reader's rules on the other table hide, are together at the end under "No clinic", never under an ID. Both tables' rules decide what each person sees.
- **A chart, a pivot and a table's groups name a reference's rows.** A breakdown by a reference column, such as visits by clinic, is drawn with the name of each row it points to, where it showed the row's ID. A summary's data now carries `names` (each row's display, by breakdown and ID) and `keys` (the value a link names the row by), and a tenant widget's view is given both.
- **A pressed bar or cell narrows by a link that lasts.** A group handed on by a chart or a pivot names a reference's row by its key, such as a clinic's `code`, with `groupOf` from `@volvel/widgets`. A page filter it narrows reads `f.clinic="hilltop"`, shows "Hilltop" in its box, and the link opens the same way after the rows are made again.
