---
"@volvel/sdk": minor
---

### For tenant developers

- **Backfill a range of days.** `volvel run <model> --from 2026-03-01 --until 2026-03-31` (or
  `range: { from, to }` on `POST …/models/run`, with `slice` beside it) fills an incremental model's table over those days, both
  included, without reading the rest. The range is cut into slices, a day each unless
  `--slice week` (Monday to Sunday) or `--slice month` says otherwise. Each slice is a run of its
  own, with its own rows and tests, that reads and writes only its days: oldest first, one after
  another. Use it to fill history for a new model, or to rebuild a month after a fix. Only a model
  that reads by a timestamp or a date can be backfilled.
- **A slice that fails stops the ones after it.** Its days keep the rows they had. Retry what
  failed, from the run's page or `POST …/pipeline-runs/<id>/retry` with `only: "failed"`, and only
  the slices that did not succeed run again, over the same range. `model` with `slice` retries one
  slice.
- **Downstream in the same slices.** With `--downstream`, an incremental model that reads the one
  backfilled runs the same slices on its own column; any other model runs once, after the last.
- **One run in the log.** A backfill is one row in Runs, with its range: "Backfill, 1 to 31 March
  2026, by day". Its page names each model's run by its slice's days.

### For operators

- **`BACKFILL_SLICES_MOST`** sets how many slices one backfill may have: 366 unless set, a year by
  day. A backfill asked for with more is refused, with the number. `MODEL_ROWS_MOST` holds for each
  slice.
