---
"@volvel/sdk": patch
---

### For tenant developers

- **Backfill picks straight from a grid of the table's partitions.** **Backfill…** opens a sheet
  with a row of months for each year (or a month of weeks, or a calendar of days, as the model is
  stored), each cell showing whether it has rows and which the last backfill wrote. Click, drag,
  Shift-click, or use the arrows and Space. Months, weeks and days are in UTC, and nothing you pick
  is widened. Before it starts, the sheet lists what each run will rewrite, one numbered line per
  month, week or day, oldest first, with about how many rows, then each model that reads it when
  you tick **Rebuild what reads it, after**. A cell chosen in a table's **Partitions** tab opens the
  same sheet with it picked, and the sheet works on a phone.
- `GET …/pipeline-runs` takes `backfill=true` to list only backfills.
