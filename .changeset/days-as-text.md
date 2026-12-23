---
"@volvel/sdk": patch
---

### For tenant developers

- **A table can filter by day when a saved query gives its days as text.** An example is a column that `to_char` makes. The table offered a filter by day for such a column, but the filter answered "The query cannot be run." Volvel now compares the day that the text begins with. Text that does not begin with a day is left out while the filter is on. If a program filters by day through the API and the column holds other text, such as names, the answer now has no rows. Before, it was 400.
