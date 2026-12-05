# Run log: develop/how-to/pipelines/run-models-from-the-cli.md

- Instance: http://localhost:8410, the walk instance of issue #410, commit `6c27126c` with the working tree of the docs lane (2026-12-04). CLI `volvel 0.9.1` from the worktree, Node v24.15.0, Linux. Terminal only.
- The tenant and workspace of this run are `docs-models` and `dev` (see the run log of [Write a model in the repository](write-a-model-in-the-repository)), with the models `revenue/daily_by_clinic` (merge) and `revenue/clinic_summary` (replace) deployed and 19 invoices. The page's commands say `--tenant fernhill --workspace sandbox`; only the slugs differ.

## The steps as followed

- `volvel run revenue/daily_by_clinic --tenant docs-models --workspace dev`: `Pipeline run 01a2429e-ee57-74b1-8348-1dcef5651279: 1 model: revenue/daily_by_clinic.`, `revenue/daily_by_clinic: succeeded. 0 inserted, 0 updated, 0 deleted.`, `Succeeded.`, exit 0.
- `… --downstream`: `Pipeline run 01a2429d-da50-7178-8a72-d48f838d1c22: 2 models: …`, `9 inserted`, `3 inserted, 0 updated, 0 deleted`, `Succeeded.`, exit 0 (the first run of both).
- `volvel run revenue/daily_by_clinic --to revenue/clinic_summary …`: two models, `0 inserted, 0 updated, 0 deleted` and `3 inserted, 0 updated, 3 deleted`, exit 0.
- `volvel run revenue/clinic_summary --to revenue/daily_by_clinic …`: `Could not run revenue/clinic_summary. "revenue/daily_by_clinic" does not read "revenue/clinic_summary", directly or not, so no run from it reaches it.`, exit 1.
- `--no-wait`: the first line only, exit 0. `--json`: one document, `pipelineRun` with `"from":"cli"` and `"status":"succeeded"`, `modelRuns` with the statement, `rows` (`given`, `inserted`, `updated`, `deleted`, `read`), `tests` (three, each `passed: true`), exit 0.
- A failing run: `accepted_values` of `daily_by_clinic.clinic` cut to `[northside]`, deployed (version 3, `changed: tests`); ran with nothing new written, and it succeeded (tests look at the rows a run wrote). Added an invoice for riverside on a new day and ran with `--downstream`:

  ```text
  Pipeline run 01a2429e-a429-718a-9fcc-b12d52aa218c: 2 models: revenue/daily_by_clinic, revenue/clinic_summary.
  revenue/daily_by_clinic: tests failed. A test of the rows failed, so they were not kept: the table holds the rows it had. "clinic" holds a value not in its list in 1 row.
  revenue/clinic_summary: blocked. "revenue/daily_by_clinic", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.
  Failed. 2 models did not succeed. "revenue/daily_by_clinic": A test of the rows failed, so they were not kept: the table holds the rows it had. "clinic" holds a value not in its list in 1 row.
  ```

  Exit 1. The pipeline run, from `GET …/pipeline-runs?limit=1`: `status` `failed`, `counts` `{"blocked":1,"tests_failed":1}`. The file was put back, deployed and run again: `1 inserted` for the riverside day, `Succeeded.`
- Errors: no `--tenant`/`--workspace` with `--downstream` or `--tenant` alone: `This needs --tenant <slug> and --workspace <slug>.` (exit 1). No model: `Say which model: …` (exit 1). Two models: `Run one model at a time: volvel run <model>.` (exit 1). `--downstream` with `--to`: the message on the page (exit 1). `--to` with no value: `Option '--to' argument is ambiguous.` (exit 2). A path that is not deployed: `There is no deployed model "revenue/nothing" in dev. Deploy it first, or check its path.` (exit 1).

## The page got wrong (and was corrected)

- A first draft said each model prints one line, when it ends. It also prints `<model>: running` when the loop sees it running (read from `model-run.ts:150-158`; no run was slow enough to show it here).
- A first draft said a run you start always runs, even for a paused model reached through another. The instance skips such a model (`kernel/pipelines.ts:169-174`, `skipped`); only the model named runs when paused. Corrected from the code.
- A first draft listed, as a way it fails, `--to` naming a model that does not exist. The command then says `There is no deployed model "<the model you ran>"`, naming the wrong model: reported as a product bug, not documented.

## Not run

- Exit 3 (a run canceled while followed) and exit 130 (Ctrl+C), and the `running` line: no run was long enough to cancel or interrupt.
- A model run in a production workspace, and a model paused by a pause (the `skipped` status).
- The console's **Operate** › **Runs** (read from the code, not walked in a browser).
