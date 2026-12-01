---
"@volvel/sdk": patch
---

### For tenant developers

- **A choice filter shows how many rows each value has.** A choice filter that reads its values from a table now shows a count after each name in the filter bar, such as "Riverside (25)". This works for a reference, an enum or a plain column. A screen reader hears "Riverside, 25 rows". The counts follow the page's other filters as they are set. Choosing a value does not change the other values' counts. The values listed stay the same, and one that no row holds under the other filters shows 0.
- **`filter-options` counts every kind of column and takes the page's filters.** Every answer now has `counts`, and an enum's values that no row holds count 0. `filters` (as `widget-data` takes them) and `zone` narrow the counts the way the page's filters narrow its inputs of that table.
- **The builder lists a column's values in "Only include rows where".** A text column or a **Row of another table** lists the values it holds under **Value**, before anything is typed. You see up to 50, the most common first, each with its count. Typing narrows the list. When there are more values than it shows, it says so, and typing finds the others on the server. A reference lists the rows it points to by their names and puts in the row's key. A value that is not in the list is kept as typed.
- **`column-values` lists a reference's rows and searches.** For a reference column, it gives the rows it points to by their key, with their display as `label`. It lists only the rows the person may read in that table. `search` keeps the values that contain the text.
