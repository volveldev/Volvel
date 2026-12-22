---
"@volvel/sdk": patch
---

### For tenant developers

- **A chart of more than 1,000 groups is drawn whole.** A chart, a pivot or a goal reads up to 10,000 groups. Before, it read the first 1,000 and said nothing. A year by day for three clinics lost its newest weeks. When there are more than 10,000 groups, the widget says "There are too many groups to show them all. Some are left out."
- **Next works in a data source's table sorted by very long numbers.** This applies to whole numbers past 9,007,199,254,740,991, decimals of more than 15 digits, and `infinity` in Postgres. Before, the second page gave the error "The cursor is not valid."
- **Next shows every row of a data source's table sorted by a list.** This applies to an `enum` in Postgres, and to an `enum` or a `set` in MySQL. Before, some rows were left out, and some came twice. In Postgres, such a column now sorts in the order of its list, as it does in MySQL.
- **A download has names where the screen has names.** A table with more than 200 different owners had long IDs in place of some names. A chart grouped by a row of another table had an ID for each group.
- **A column filter takes a fraction for a column of whole numbers.** From 1.5 finds 2 and more. A range that ends before it begins finds no rows. Before, both gave an error in place of the table.
- **The API deletes a row by its ID in capital letters, and says so.** The list route deleted the row and answered that it was missing. The route for one row answered that the row was not found, and kept it. The answer now gives the ID in small letters.
