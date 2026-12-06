---
"@volvel/sdk": minor
---

### For tenant developers

- **Incremental and history settings in the model editor.** A model's settings now have
  "Each run reads" (all rows, or only new rows by a column, looking back a while), and "How it
  writes" offers "Keep each version", with the columns that open a version, what dates it, and
  what happens when a key is no longer given. A choice that does not fit is shown disabled, with
  why. The one sentence under the write mode says it all: "Merges on order_id. Reads only new rows
  by changed_at, looking back 1 day."
- **The deploy review says how a model reads and keeps its rows.** It says when a model starts or
  stops reading only new rows, when its `by` or lookback changes, whether an index serves the
  window or every row is read, and what a change to or from keeping each version does to the rows
  already there. When a change leaves the rows kept so far out of step, it says to run a full
  refresh after the deploy, in the console and in `volvel deploy`'s review.
- **Run a full refresh from the pipeline graph.** An incremental model's Run menu has "Run a full
  refresh…", which says first what it will do. The run sheet says which rows the next run will
  read.
- **A derived table's page shows what was read and kept.** Its history shows the window the last
  run read and the highest value kept; a model that keeps each version shows how many versions are
  current and closed, and its rows open on "Current versions only", which can be taken off.
