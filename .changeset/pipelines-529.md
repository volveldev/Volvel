---
"@volvel/sdk": minor
---

### For tenant developers

- **The partition grid.** A partitioned derived table's page has a Partitions tab: its model's
  partitions across, newest first, each cell in the words the rest of the console uses
  (Succeeded, Failed, Tests failing, Running, Queued, Canceled, "Built, no record", Never run), with
  a legend. A model partitioned by day shows a month at a time; one by week or month, two years.
  "Only failed" narrows it to what went wrong, and the address keeps what you chose, so a reload or
  a link shows the same. The model's row says "Inputs changed since its last run" when they have:
  a single partition is never marked stale.
- **A backfill's run page shows its slices** in the same grid, a row for each model it ran by
  slices, and updates as each slice ends.
- **From a cell**, open the run that last wrote it, or run it again, alone or with every model
  that reads it, after a preview of what the run changes. Shift with an arrow key, or Shift and a
  click, chooses several of a model's partitions to run as one backfill. Running is offered from a
  tablet's width up; on a phone, each model's partitions are a list of their states.
- The grid is a real grid for the keyboard and screen readers: the arrow keys move, Enter opens a
  cell, Escape lets it go, and each cell is read as its model, its days and its state.
- **The model editor sets `partition` and `keep`.** Under Reads, choose partitions by day, week or
  month, and keep only recent ones. Each is offered only when it applies (a model that reads new
  rows by a date or a timestamp, and replaces or merges), and says why when it does not.
