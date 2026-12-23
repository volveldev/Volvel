---
title: Run models from the command line
description: Run one deployed model, the models that read it, the models it reads, the models on the way to others, or a whole pipeline, follow the run to its end, and read the exit code a script can act on.
subjects: [models, pipelines, cli]
since: "0.10"
---

## Run models from the command line

By the end you have started a run of a deployed model with `volvel run`, with what reads it, after what it reads, to chosen models, and of a whole pipeline, followed it, and know what each exit code means.

## Before you start

- The model is deployed to the workspace. A repository's models are written in [Write a model in the repository](write-a-model-in-the-repository); this page runs the two of Fernhill's `revenue` pipeline in the dev workspace `sandbox`.
- You are signed in (`volvel whoami` names you). See [Sign in to more than one instance](../cli/sign-in-with-profiles).
- You hold `model_run:write` in the workspace. The built-in roles Tenant admin, Workspace admin and Developer hold it. See the [permissions reference](../../../administer/reference/permissions).

## Run models

Both `--tenant` and `--workspace` are needed. Any of `--tenant`, `--workspace`, `--downstream`, `--upstream`, `--pipeline`, `--to` and `--no-wait` tells `volvel run` that the path is a model on the instance, not a script to run on your machine: see [Run a script on your machine](../cli/run-a-script-locally).

:::steps
1. Run one model:

   ```bash
   volvel run revenue/daily_by_clinic --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a2429e-ee57-74b1-8348-1dcef5651279: 1 model: revenue/daily_by_clinic.
   revenue/daily_by_clinic: succeeded. 0 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   The first line names the pipeline run and the models in it. Each model prints a line when it ends: its status, and the rows its run added, changed and took away, or its error. A model that is running when the command looks prints `revenue/daily_by_clinic: running` first. A model that waits for the models it reads, or for a run of itself that is going, prints nothing until it runs. The command looks once a second, and ends with the pipeline run's status. A model whose tests failed prints `Nothing was kept.` when the run has no error to say.
2. Run it with every model that reads it, directly or not:

   ```bash
   volvel run revenue/daily_by_clinic --downstream --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a2429d-da50-7178-8a72-d48f838d1c22: 2 models: revenue/daily_by_clinic, revenue/clinic_summary.
   revenue/daily_by_clinic: succeeded. 9 inserted, 0 updated, 0 deleted.
   revenue/clinic_summary: succeeded. 3 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   Each model starts when the models it reads in this run have succeeded.
3. Run only the models on the way from one model to others:

   ```bash
   volvel run revenue/daily_by_clinic --to revenue/clinic_summary --tenant fernhill --workspace sandbox
   ```

   `--to` names models that read the one you run, directly or not. Repeat it, or separate the names with commas: `--to a,b`. It runs the model and every model on a path from it to the ones named, and no others. `--downstream` and `--to` cannot be used together.
4. Run what a model reads first, then the model:

   ```bash
   volvel run revenue/clinic_summary --upstream --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a25e80-6974-7273-893d-ea5cb15c4df0: 2 models: revenue/daily_by_clinic, revenue/clinic_summary.
   revenue/daily_by_clinic: succeeded. 0 inserted, 0 updated, 0 deleted.
   revenue/clinic_summary: succeeded. 0 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   `--upstream` runs every model the one you name reads, directly or not, extracts included, in the order they read each other, and then it, in one pipeline run. A table people fill is not a model, so it is read as it is. With `--downstream` too, it runs the whole line: what the model reads, the model, and what reads it. `--upstream` does not go with `--to`, nor with a backfill's `--from`.
5. Run a whole pipeline, every model in it:

   ```bash
   volvel run --pipeline revenue --tenant fernhill --workspace sandbox
   ```

   ```text
   Pipeline run 01a25e80-6c90-77a1-a6d6-a53c1b3d5d27: the pipeline revenue, 2 models: revenue/daily_by_clinic, revenue/clinic_summary.
   revenue/daily_by_clinic: succeeded. 0 inserted, 0 updated, 0 deleted.
   revenue/clinic_summary: succeeded. 0 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   `--pipeline` takes the pipeline's path, which is its folder's, in place of a model. Each deployed model of the pipeline and of its sub-pipelines, the folders under it, runs in one pipeline run, in the order they read each other. A model of the pipeline that reads a model outside it does not run that one: it reads its table as it is. With `--downstream`, the models outside the pipeline that read its models run after them. A paused model of the pipeline is skipped, and so is each model of a paused sub-pipeline. With `--from` and `--until`, it backfills the pipeline and its sub-pipelines over that range (see [Backfill a range of days](backfill-a-range#backfill-a-pipeline)). `--pipeline` does not go with a model's path, `--upstream` or `--to`. If the pipeline's `folder.yaml` gives a title, the first line names the pipeline by its title and its path, for example "the pipeline Revenue (revenue)".
6. To see what a run would do before you start it, add `--check`:

   ```bash
   volvel run revenue/clinic_summary --upstream --check --tenant fernhill --workspace sandbox
   ```

   It starts nothing. It prints the model runs it would make, and a line for each model with what its run would rewrite: an incremental model's values of the column it reads by, from its table's highest value less the lookback to now (`Rewrites <column> from <lowest> to <now>.`), or `Rewrites its table whole.` for a model that replaces its table. A model with a run that is going says so, with that run's ID: the new run would wait for it.
7. To start a run and not wait for it, add `--no-wait`:

   ```bash
   volvel run revenue/daily_by_clinic --no-wait --tenant fernhill --workspace sandbox
   ```

   It prints the first line and exits 0 when the run has started, whatever the run does. The run is in the console under **Operate** › **Runs**, listed as a model run.
8. To read the run as JSON, add `--json`. It prints nothing until the run ends, then one document with `pipelineRun` and `modelRuns`, each model run with its rows, tests and error. With `--no-wait` it prints `pipelineRun` as it started.
:::

## What a model's line says

A model's line ends with one of these words. A word with two parts is written with a space.

| Word | What happened | What the derived table holds |
| --- | --- | --- |
| `succeeded` | The rows were written and the tests passed. | The rows of this run. |
| `failed` | The run stopped on an error, and the line says it: a limit passed, a merge key the SELECT repeats, a timeout. | The rows it had. |
| `tests failed` | The rows were written, a test failed, and none were kept. | The rows it had. |
| `blocked` | A model it reads in this run did not succeed, so it did not run. | The rows it had. |
| `skipped` | It is paused and the run reached it through another model, so it did not run. | The rows it had. |
| `canceled` | Someone canceled it. | The rows it had. |

The tests, the limits and the write modes are in [Models in detail](../../reference/pipelines/models-in-detail). A failed run looks like this:

```text
revenue/daily_by_clinic: tests failed. A test of the rows failed, so they were not kept: the table holds the rows it had. "clinic" holds a value not in its list in 1 row.
revenue/clinic_summary: blocked. "revenue/daily_by_clinic", which it reads, did not succeed, so it was not run. Its table keeps the rows it had.
Failed. 2 models did not succeed. "revenue/daily_by_clinic": A test of the rows failed, so they were not kept: the table holds the rows it had. "clinic" holds a value not in its list in 1 row.
```

## See a run again

`volvel runs <pipeline run id> --tenant <slug> --workspace <slug>` shows a pipeline run, as `volvel run` started it: "Pipeline run of *model*: *status*", or "Pipeline run of the pipeline *title* (*path*): *status*" for a pipeline's run, or the path alone for a pipeline with no title, then a line for each model with how it ended, as the lines above say. `--json` prints `pipelineRun` and `modelRuns`. A script run's ID, or a flow run's, shows that run.

To follow a pipeline run that goes on, use `volvel logs <pipeline run id> -f --tenant <slug> --workspace <slug>`. It prints the same lines as `volvel run` and has the same exit codes.

## Exit codes

| Code | When |
| --- | --- |
| 0 | The pipeline run succeeded, or `--no-wait` started it. |
| 1 | A model failed, failed its tests, or was blocked; or the run could not be started, as for a model that is not deployed. |
| 2 | A flag the command does not take, or one that lacks its value. |
| 3 | The run was canceled while the command followed it. |
| 6 | The instance did not answer for 2 minutes, or did not confirm that the run started. The command does not know how the run ends, and the message says how to follow it or where to look. See [When the instance does not answer](../../reference/command-line/flags-and-exit-codes#when-the-instance-does-not-answer). |
| 130 | You pressed :kbd[Ctrl+C] while it followed the run. The run goes on, and the command says how to follow it again: `volvel logs <pipeline run id> -f --tenant <slug> --workspace <slug>`. |

A script can act on them:

```bash
if ! volvel run revenue/daily_by_clinic --downstream --tenant fernhill --workspace sandbox; then
  echo "The revenue pipeline did not succeed, or its end is not known."
fi
```

## The result

The derived tables hold the rows of the run, in the same transaction: a person or an app reading a table sees the rows it had until the run ends, never an empty table. The run is in the console under **Operate** › **Runs** as a model run, whoever started it, with where it was asked from: the CLI.

The model you name runs even when it is paused. A paused model that the run reaches through the model you named is skipped, and the models after it run on the rows it had. A second run of a model waits behind a run of it that is going.

## If it does not work

- **`This needs --tenant <slug> and --workspace <slug>.`** A model run names both.
- **`Say which model: volvel run <model> --tenant <slug> --workspace <slug> [--downstream | --upstream | --to <model>], or which pipeline: volvel run --pipeline <path>.`** The path of a model, or `--pipeline`, is missing.
- **`There is no deployed model "revenue/nothing" in sandbox. Deploy it first, or check its path.`** The path is not a model of the workspace's deployed version. `volvel build` lists the paths of the models in the repository. With `--to`, the path named is the one that is not deployed, whichever it is: the model you run or one of the models after it.
- **`--downstream and --to cannot be used together.`** Use one. So it is for `--upstream` and `--to`, and for `--upstream` and `--from`.
- **`Run a model or a pipeline, not both`.** Give the model's path, or `--pipeline`.
- **`Could not run the pipeline nothing. The pipeline "nothing" has no deployed models, so there is nothing in it to run.`** No deployed model is in that pipeline. Check its path: it is the pipeline's, such as `revenue`, not a model's path.
- **A refusal that names `model_run:write`.** Ask a workspace admin for it.
- **`Could not run revenue/clinic_summary. "revenue/daily_by_clinic" does not read "revenue/clinic_summary", directly or not, so no run from it reaches it.`** A model named by `--to` does not read the model you ran. `--to` goes from the model you run to models that read it.

See [the command reference](../../reference/cli) for `run`, and [Flags, environment and exit codes](../../reference/command-line/flags-and-exit-codes).
