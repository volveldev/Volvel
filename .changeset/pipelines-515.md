---
"@volvel/sdk": minor
---

### For operators

- **Workers can land many rows for one model run, and the table changes once.** The work of a
  model run on a worker (a code model's, an extract's, in this release) hands its rows to the
  control plane in gzipped chunks, which wait in a staging table in the database the table is in.
  When the rows end, the model's write puts them in the table in one transaction, with its write
  mode and tests, as a SQL model's run does. A failure anywhere, a cancel, or a worker that stops
  answering leaves the table as it was, and the run says why. Rows waiting take about their own
  size on the database's disk, and write no WAL until the write.
- **Two new settings.** `LANDING_SESSION_MB_MOST` (2048) bounds how much one run may land, in
  megabytes of CSV; `MODEL_ROWS_MOST` bounds the same rows by count. `LANDING_POOL_SIZE` (2) is
  the connections each replica uses, for each database, to copy landed rows; when they are all
  busy, a worker is told to wait a second. A background step drops what a run that is over had
  landed, within a minute.
