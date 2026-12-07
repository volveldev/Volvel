---
"@volvel/sdk": minor
---

### For tenant developers

- **Fernhill shows the whole pipeline.** The example now copies the visits of VetBase, its old
  practice system, with an extract read on a worker (`vetbase/visits`, its local times named with
  `zones`), counts them by day and clinic in a model partitioned by month and read incrementally
  (`vetbase/daily_visits`), and keeps each version of the clinics' opening hours
  (`practice/clinic_hours`, a history). The setup script runs them in both workspaces and
  backfills May 2023. It needs the old records: where they cannot be made, the sandbox deploys with
  a warning, the promotion to Clinics is refused, and the script says to set
  `OLD_RECORDS_ADMIN_URL` and run it again.
- **The SQL editor offers the functions that give rows** after `from`, `join` and `lateral`:
  `jsonb_to_recordset`, `jsonb_array_elements`, `generate_series`, `unnest` and the others, beside
  the tables, so flattening landed JSON is suggested where it is written. In the model editor and
  in Queries.
- **New pages in the docs:** copy a data source's table, land JSON and flatten it, keep the history
  of a table, make a model read only new rows, backfill a range, and partition a model's table;
  the reference's History and Code models sections; and why a pipeline's rows are kept in
  Postgres.
