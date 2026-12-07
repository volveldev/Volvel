---
"@volvel/sdk": minor
---

### For tenant developers

- **Partitions of a derived table.** A model that reads new rows by a date or a timestamp can say
  `partition: day`, `week` (Monday to Sunday) or `month`, in its YAML or in `defineModel`. Its
  table stays one table, but each run rewrites whole partitions: its window starts at the start of
  the partition that holds its lower bound, so a day, a week or a month is never left half
  written. With `lookback: 2 days` and `partition: month`, a run on the 1st or 2nd of a month
  rewrites the month before too. It needs `writeMode` `replace` or `merge`; a history is never
  partitioned.
- **Backfills go a partition at a time.** `volvel run <model> --from … --until …` on a partitioned
  model runs one partition after another, the range widened to whole partitions. `--slice` may be
  left out; another grain than the model's is refused, naming it.
- **Each partition's last run is recorded.** `GET …/models/<path>/partitions` lists them, newest
  first: succeeded, failed, tests failed, cancelled, waiting, running, "Built, no record" (rows no
  run recorded, such as after a clone) or never run, with its rows and the run that wrote it, and
  the inputs that changed since the model's last run. A partition is never marked stale: an older
  one changes by a backfill of its range.
- **`keep: 24 months`** (or weeks, or days) keeps only recent partitions: each run deletes the rows
  before the oldest one kept, counted in its deleted rows. The deploy review says how many rows the
  next run deletes when `keep` is added or shortened, and a backfill before what is kept is
  refused. Turning `partition` on, off or to another grain changes no row.
- A partition with more rows than `MODEL_ROWS_MOST` fails its run, suggesting a smaller grain.
