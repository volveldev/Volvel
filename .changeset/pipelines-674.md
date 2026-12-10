---
"@volvel/sdk": patch
---

### For tenant developers

- **Queries and the model editor share one table browser.** It lists the workspace's tables with
  their row counts, the tables pipelines build, the data sources and, on Queries, the saved
  queries. Type to find a table or a column; drag one into the SQL, or press Enter on it to put
  it at the cursor. The tables you open, the browser's width and the rows tab you chose are kept
  through a reload.
- **Queries is a workbench.** The tables are on the left, the SQL in the middle and the rows below
  it, in tabs: Rows, Columns, and Details for what a saved query is for and its parameters. The
  query's name has a pencil to rename it, and Remove is under the ⋯ menu.
- **The row limit is a chip.** `Limit 1,000 ▾` offers 100, 1,000 or the most a run may give, in
  place of the "Rows to return" and "Rows to preview" fields.
- `GET …/queries/schema` gives each table's `rows`, about how many it holds, to whoever may read
  the workspace's tables, and `mostRows`, the most rows one run may ask for.
