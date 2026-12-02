---
"@volvel/sdk": minor
---

### For tenant developers

- **A table is changed through a draft and a deploy, as a script or a flow is.** Making a table,
  adding, changing, renaming or retiring a column, its description, what stands for a row, its
  indexes and who sees its rows are saved on the table's page as a draft. The table, its rows and
  everything that reads it stay as they are until the draft is deployed. The page says a draft is
  waiting, what it changes against the live table and what deploying it would do, with **Deploy**,
  **Discard draft** and the draft's earlier versions; the **Deploy** screen lists it beside the
  other drafts. A new table is listed as **Draft, never deployed** until its first deploy.
- **A deploy says what data it hides before you make it.** Retiring a column that holds values,
  or a table that holds rows, is named in the preview with how many rows, in plain words. Nothing
  is dropped: the data is kept, and comes back with the column or the table.
- Rows are not drafted: adding and changing rows works as before. Bring back, take over from code
  and retire are drafts too. A production workspace takes no drafts; its tables change by
  promotion. `PUT …/resources/<table>` still writes a table at once, as it does every other kind
  of resource, for scripts and setup that call the API.
- **Tables made in the console are now promoted to production.** A deploy of drafts takes the
  workspace's console tables as they stand, as it takes scripts and flows, so promoting the
  workspace brings them to production. Before, a table made in the console stayed in that
  workspace. Check what your development workspace holds before its next promotion.
