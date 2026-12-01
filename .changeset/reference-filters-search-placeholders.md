---
"@volvel/sdk": patch
---

### For tenant developers

- **A page filter on a reference column offers rows by their names.** A choice filter whose `from` is a reference lists the rows it points to by their display, sorted by it, and only those the person's own rules on that table let them read. The `filter-options` answer gives each row's count of rows that point to it in `counts`, beside `labels`.
- **A filter link on a reference survives a reseed.** A reference filter's value, and the `f.<name>=` a link holds, is the other row's key: its display column when that is unique, or else its first unique column, such as a clinic's `code`. `f.clinic="riverside"` opens filtered the same way after the rows are made again, where a row's ID does not. An ID is still taken.
- **A search through a reference finds its row's name.** A search, or a text filter, that looks in a reference column matches the display of the row it points to ("north" finds the visits of Northside), not its ID. The other table is read once for the search, through its own rules.
- **A confirmation names a reference's row.** `{clinic}` in a confirmation's title or words is written as the name of the row it points to, and `{clinic.code}` as a column of that row. A field the table does not have, or a dot after a column that is not a reference, is named among the page's problems, and publishing or a deploy refuses it.
