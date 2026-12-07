---
"@volvel/sdk": minor
---

### For tenant developers

- **Backfill from the console.** A model that reads only new rows has **Backfill…** in the
  pipeline graph's Run section, in the model editor and on its derived table's page. Choose the first and last days (or **Last 7 days**, **Last
  month**), the slice (a day, a week or a month; a partitioned model is cut into its partitions),
  and whether what reads it runs too.
- **See what it will do before it starts.** The dialog says how many slices and model runs the
  backfill makes, which models run in slices and which run once after the last, what each slice
  does to the rows of its days, and, as a guide, what its last slice of the same grain wrote. A range
  the instance would refuse (more slices than it allows, a model that reads by an integer, days
  before what a partitioned model keeps) is refused there, in the same words, before anything
  starts.
- **Follow it.** Started, it opens the run's page, which counts the slices (done, failed, running,
  waiting, not run) as they end, and **Show the slices** opens them as a grid. A range of
  partitions chosen in a grid opens the same backfill dialog on those days. **Re-run** then offers
  **Retry the slices that did not succeed**. A phone shows a backfill's progress and history;
  starting one is from a tablet's width up.
- **Check a run without starting it.** `volvel run <model> --from <day> --until <day> --check`
  prints what the backfill would run and starts nothing. `check: true` on `POST …/models/run`
  answers the same, for any run.
