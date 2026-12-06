---
"@volvel/sdk": minor
---

### For tenant developers

- **A model can read only new rows.** Add `incremental: { by: changed_at, lookback: 1 day }` to a
  model, in YAML or `defineModel`, and each run reads the rows whose `by` is from the highest value
  its table holds, less the lookback, up to when the run starts. A merge merges those rows, so a
  row that arrives late is added or updated, never repeated; a replace replaces the rows of that
  window. `by` is a timestamp, a date or an integer the SELECT gives; the lookback is 1 day unless
  it says otherwise, and an integer must say one. An incremental append is refused. The first run
  reads every row. Index the input's column that `by` passes through, so a run reads only the
  window.
- **A full refresh.** `volvel run <model> --full-refresh` (or `full: true` on
  `POST …/models/run`) reads every row and replaces the whole table, whatever its write mode. A
  retry of it is one too.
- **A run says which rows it read.** The run's page, `volvel run` and `volvel run --json` show an
  incremental model's window and the highest value it kept.
