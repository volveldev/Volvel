---
"@volvel/sdk": patch
---

### For operators

- **A table stays on the page when a filter by column cannot be read.** Before, an error replaced the whole table, with its headings and the button that clears the filter. The error came back after a reload, because the filter is in the page's address. The table now keeps its headings and its filters, and the error shows above them.
- **A range that starts after its end is not sent.** The field says "The start is after the end.", and the table keeps the filter that it had. This also happens for a moment while you type 100 after a From of 50.
- **Money that a column keeps in cents is filtered in the amount you see.** Type 100 to find $100.00 and more. Before, 100 meant 100 cents, which is $1.00. The filter above the table now shows the amount as money too. A link that you saved keeps its meaning.

### For tenant developers

- **A view is told why its rows cannot be read under the reader's filters.** The new field `filterProblem` of a `rows` input holds the reason. The rows are then empty and the columns are still there, so the view can show its headings and a way to clear the filter.
