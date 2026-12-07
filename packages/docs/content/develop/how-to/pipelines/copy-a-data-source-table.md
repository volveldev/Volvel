---
title: Copy a data source's table with an extract
description: Write an extract model that copies a table of a data source into a derived table, read on the tenant's worker, only the rows changed since the last copy, with its times read in the right zone.
subjects: [models, pipelines, data-sources, workers]
since: "0.11"
---

## Copy a data source's table with an extract

By the end you have an extract model, `vetbase/visits`, that copies the visits of Fernhill's old practice system into a derived table. A worker reads the source; each run after the first reads only the visits changed since the last copy, and merges them on the visit's number. SQL models can then join the visits with the workspace's own tables.

## Before you start

- A tenant repository you can build and deploy, and a dev workspace. This page uses Fernhill (`--tenant fernhill --workspace sandbox`); see [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).
- A data source declared in the repository and set up in the workspace. Fernhill declares `old-records` in `platform/old-records.data_source.yaml`, a Postgres database with a table `visit`, and its seed sets it up in both workspaces. A source that is not set up refuses the deploy: set up its connection under **Data** › **Data sources**.
- A worker that can reach the source. The deploy and every run read it on the tenant's worker, not on the instance. A worker started beside the instance reaches what the instance's `EGRESS_ALLOW` lets it; on a worker host, a source on a private address needs the operator's `WORKER_SOURCE_ALLOW`. See [What an instance connects to](../../../self-host/explanation/running/egress-and-offline).
- A database user for the source that may only read (`select`): a worker is given its password for each read.
- To deploy: `bundle:write` and `deployment:write`. To run: `model_run:write`. See the [permissions reference](../../../administer/reference/permissions).
- No folder `vetbase/` in the repository yet. Fernhill's repository already holds the file below.

## Write the extract

:::steps
1. Make `platform/vetbase/visits.model.yaml`:

   ```yaml title=platform/vetbase/visits.model.yaml
   schemaVersion: 1
   body:
     description: "VetBase's visits, copied from the old records by a worker: each night only the visits changed since the last copy, merged on VetBase's visit number."
     extract:
       source: old-records
       table: visit
       rename:
         updated_at: changed_at
       zones:
         seen_at: America/Los_Angeles
         updated_at: America/Los_Angeles
     writeMode: merge
     mergeKey:
       - visit_no
     incremental:
       by: changed_at
       lookback: 1 day
     triggers:
       - type: schedule
         cron: 0 2 * * *
         timezone: America/Los_Angeles
     tests:
       - type: not_null
         column: visit_no
       - type: unique
         columns:
           - visit_no
   ```

   What each part does:

   - `extract` names the data source, by its path, and its table, by its name in the schema the source is bound to. An extract has no `sql`: its columns are the source table's. `columns` would pick some of them; left out, every column is copied that a table's column can hold.
   - `rename` gives a source column another name in the derived table. `id`, `created_at` and `updated_at` are columns every derived table has of its own, so a source column with one of those names must be renamed. Every other name in the file (`mergeKey`, `incremental.by`, the tests) is the derived table's, so `changed_at`, not `updated_at`.
   - `zones` names the time zone of a column of times without a time zone, by the source's name. VetBase kept its times in Pacific time with no zone; left out, they are read as UTC, and a visit at 10:45 would show as 2:45 AM in Los Angeles.
   - `writeMode: merge` on `visit_no` adds the visits that are new and changes the ones that changed.
   - `incremental` reads only the rows whose `changed_at` is from the highest one the table holds, less a day. See [Make a model read only new rows](make-a-model-incremental).
   - The schedule copies the changes each night at 2:00. A data source does not say when its tables change, so an extract takes no `inputs` trigger.
2. Build:

   ```bash
   volvel build
   ```

   The build checks the extract's own fields. It does not know the source's columns: the deploy reads them.
3. Look at what a deploy would do:

   ```bash
   volvel deploy --preview --tenant fernhill --workspace sandbox
   ```

   ```text
   Model vetbase/visits (new)
     A new derived table: it merges rows at each run on `visit_no`, and is empty until its first run.
     Its first run reads every row; each run after it reads only new rows, from the highest `changed_at` kept, less 1 day.
     `seen_at` is a time without a time zone: it is read as America/Los_Angeles.
     `fee_amt` is numeric, kept as a number: about 15 significant digits are kept.
     `changed_at` is a time without a time zone: it is read as America/Los_Angeles.
     Nothing reads it.
   ```

   To write this, the deploy asked a worker to read the columns of `old-records.visit`, and waited for its answer. Without `zones`, the review says of each such column "it is read as UTC. Name its zone under `extract.zones` if it is another."
4. Deploy, then run it:

   ```bash
   volvel deploy --tenant fernhill --workspace sandbox
   volvel run vetbase/visits --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a24e2d-6fc4-70c3-b2db-9602b33fb921: 1 model: vetbase/visits.
   vetbase/visits: running
   vetbase/visits: succeeded. 3207 inserted, 0 updated, 0 deleted. Read 3,207 rows of old-records.visit as it was at 2026-12-07 01:45:31.528515+00. Read every row: its table held no changed_at to start from. Highest kept: 2023-06-30 07:00:00+00.
   Succeeded.
   ```

   The worker read the table in one snapshot, at the moment it names. The first run reads every row.
5. Run it again. This time it reads only the window:

   ```text
   vetbase/visits: succeeded. 0 inserted, 0 updated, 0 deleted. Read 28 rows of old-records.visit as it was at 2026-12-07 01:45:35.529615+00. Read changed_at from 2023-06-29 07:00:00+00 to 2023-06-30 07:00:00+00. Highest kept: 2023-06-30 07:00:00+00.
   ```

   The 28 rows of the last day were read again, and none had changed, so none was written.
:::

## The result

The derived table `vetbase/visits` holds a row for each visit, with `seen_at` and `changed_at` as instants: VetBase's `2019-03-01 10:45:00` is `2019-03-01T18:45:00Z`. Read it as any table, or join it in a SQL model by its path, `"vetbase/visits"`. Its rows are written only by the model. The run's page under **Operate** › **Runs** shows the snapshot and the window it read.

An incremental read does not see a row deleted at the source. Run a full refresh now and then to take such rows out:

```bash
volvel run vetbase/visits --full-refresh --tenant fernhill --workspace sandbox
```

```text
vetbase/visits: succeeded. 3207 inserted, 0 updated, 3207 deleted. Read 3,207 rows of old-records.visit as it was at 2026-12-07 01:43:43.527363+00. Read every row: a full refresh. Highest kept: 2023-06-30 07:00:00+00.
```

The same extract in code is `defineModel({ path: "vetbase/visits", extract: { source: "old-records", table: "visit", … }, … })`, with the same fields as the file's `body`.

## If it does not work

- **`The data source "old-records" is not set up in this workspace: a worker has nothing to read.`** The deploy is refused until the source is set up under **Data** › **Data sources** in that workspace.
- **`No worker answered to read the columns of old-records.visit.`** The deploy waits up to 30 seconds for a worker. Start one for the workspace, or the pool the data source's `worker:` names, and deploy again. A deploy that once had an answer goes on with the columns read last, and the review says when they were read.
- **`` `updated_at` is a column every derived table has of its own.``** Give the source's column another name under `extract.rename`, as the refusal suggests.
- **A run that waits.** Until a worker takes the read, the run is Queued, and after 10 minutes with none it fails: `No worker took the read of old-records.visit in time.`
- **The source could not be reached, refused the password, or its table changed.** The run says which, and the table keeps the rows it had. A worker host that may not reach the source's address says it needs `WORKER_SOURCE_ALLOW`: ask your operator.
- **`tests failed`.** A test of the rows failed, so none of them was kept. With a test that lists the statuses `C` and `X` only, the run says `"status" holds a value not in its list in 145 rows.` Models that read the table are Blocked and keep their rows too.

The source's faults, each with the run's words, are listed in [Models in detail](../../reference/pipelines/models-in-detail#extract-runs).
