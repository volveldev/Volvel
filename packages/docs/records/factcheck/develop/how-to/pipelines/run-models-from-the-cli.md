# Fact-check record: develop/how-to/pipelines/run-models-from-the-cli.md

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e, with the working tree of the docs lane). Paths are under `packages/cli/src` unless they start with `apps/`, `packages/`. Written by the writer, from the code and from a run (see the run log). Checked by a second agent on 2026-12-04, against the code: every claim below was read in its source, and the flags, messages and exit codes were compared with the code exactly.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `volvel run <model>` needs `--tenant` and `--workspace`; any of `--tenant`, `--workspace`, `--downstream`, `--to`, `--no-wait` makes `run` start a model on the instance. | `model-run.ts:187-189`; `cli.ts:1404` | second agent, 2026-12-04 | corrected: the page said only `--tenant` and `--workspace` tell it from a script run on this machine; it now lists all five flags |
| `This needs --tenant <slug> and --workspace <slug>.` | `cli.ts:406-407`; run | second agent, 2026-12-04 | holds |
| `Say which model: …`; `Run one model at a time`. | `model-run.ts:80-85`; run | second agent, 2026-12-04 | holds |
| `--downstream` and `--to` cannot be used together (message). | `model-run.ts:88-92`; run | second agent, 2026-12-04 | holds |
| `--to` is repeated or comma-separated; `--to` with no value is refused by the option parser (exit 2). | `model-run.ts:54-59,74,86-87`; run (`Option '--to' argument is ambiguous.`, exit 2) | second agent, 2026-12-04 | holds |
| `--to` runs the model and the models on a path from it to those named; a `--to` that does not read the model is refused with 400 and the sentence quoted. | `apps/control-plane/src/kernel/pipelines.ts:79-122`; run | second agent, 2026-12-04 | holds |
| `--downstream` adds every model that reads it, directly or not. | `apps/control-plane/src/kernel/pipelines.ts:79-122` | second agent, 2026-12-04 | holds |
| First line `Pipeline run <id>: N models: a, b.`; one line a model with `inserted, updated, deleted`; last line `Succeeded.` | `model-run.ts:42-51,117-119,165-169`; run | second agent, 2026-12-04 | holds |
| A model running when the command looks prints `<path>: running`; waiting and queued print nothing. | `model-run.ts:44,152-159` | second agent, 2026-12-04 | holds |
| The command looks once a second. | `model-run.ts:179` | second agent, 2026-12-04 | holds |
| `--no-wait` prints the first line and exits 0; with `--json`, `{ pipelineRun }`. | `model-run.ts:121-124`; run | second agent, 2026-12-04 | holds |
| `--json` prints `{ pipelineRun, modelRuns }` when the run ends, each with rows, tests, error. | `model-run.ts:161-171`; run | second agent, 2026-12-04 | holds |
| Where the run is listed: **Operate** › **Runs**, as a model run, with where it was asked from. | `.changeset/pipelines-401.md`; `apps/console/src/nav.ts:141`; `apps/control-plane/src/routes/pipelines.ts:131-135` | second agent, 2026-12-04 | holds |
| Status words of a model's line: succeeded, failed, tests failed, blocked, skipped, canceled. | `model-run.ts:30-40,42-51`; `routes/pipelines.ts:31-50` | second agent, 2026-12-04 | holds |
| `tests failed` and `blocked` lines and the final `Failed. 2 models did not succeed. …` line quoted. | `apps/control-plane/src/kernel/pipelines.ts` (blocked message); `kernel//data/model-run.ts:603-628`; run | second agent, 2026-12-04 | holds |
| A failed or blocked model keeps the table's rows. | `kernel/data/model-run.ts` (one transaction; `RunStopped` rolls back); run (table read after the failure) | second agent, 2026-12-04 | holds |
| `skipped`: a paused model that a run reaches through another is skipped; the model named runs even when paused. | `apps/control-plane/src/kernel//pipelines.ts:170-174,198-232,308-310` | second agent, 2026-12-04 | holds |
| Exit codes 0 succeeded, 1 failed, 3 canceled, 2 flag errors, 130 after Ctrl+C. | `follow.ts:161`; `model-run.ts:171,173-178`; `commands.ts:116-120`; `cli.ts:1459-1478`; run (0, 1, 2) | second agent, 2026-12-04 | holds |
| A second run of a model waits behind a run of it that is going. | `.changeset/pipelines-401.md`; `kernel//pipelines.ts:266-300,329-343` | second agent, 2026-12-04 | holds |
| A reader sees the rows it had until the run ends. | `.changeset/pipelines-400.md`; `kernel/data/model-run.ts:343` (delete and insert in one transaction) | second agent, 2026-12-04 | holds |
| `model_run:write`; the built-in roles Tenant admin, Workspace admin and Developer hold it. | `packages/manifest/src/permissions.ts:419-428`; `packages/db/migrations/0123_pipeline_run.sql:131-142` (roles with `flow_run:write` except `agent_runner`); `apps/console/src/builtinRoles.ts:8-95` | second agent, 2026-12-04 | corrected: the page said every built-in role that starts flow runs holds it; `agent_runner` starts flow runs and does not. It now names the three roles |
| `There is no deployed model "…" in <workspace>. Deploy it first, or check its path.` | `model-run.ts:103-107`; run | second agent, 2026-12-04 | holds |
| The run records where it was asked from: the CLI. | `apps/control-plane/src/routes/pipelines.ts:131-135`; run (`"from":"cli"` in `--json`) | second agent, 2026-12-04 | holds |
| A flag the command does not take, or one without its value, exits 2 (the argument parser's refusal). | `cli.ts:1475-1478` | second agent, 2026-12-04 | holds |
| `--to` given with only empty names is refused (`--to needs a model.`); not on the page. | `model-run.ts:86-87` | second agent, 2026-12-04 | holds |
| A model named by `--to` that is not deployed answers 404, which the command words as no deployed model for the model being run (misleading). Not claimed on the page. | `kernel/pipelines.ts:87-90`; `model-run.ts:103-107` | second agent, 2026-12-04 | holds as code; not claimed |
| The model named runs even when paused; a paused model reached through it is skipped, the models after it run. | `kernel/pipelines.ts:170-174,308-310` | second agent, 2026-12-04 | holds |
| A canceled pipeline run exits 3 and prints `Canceled.`; a failed one prints `Failed.` and the run's error. | `model-run.ts:40,165-171`; `follow.ts:161`; `kernel/pipelines.ts:355-365` | second agent, 2026-12-04 | holds |
| The run records `from: cli` because the CLI sends `x-volvel-client: cli` on every request. | `cli.ts:128`; `routes/pipelines.ts:131-135` | second agent, 2026-12-04 | holds |
| `volvel run <model> --to <unknown>` names the model the instance did not find | packages/cli/src/model-run.ts:107-109 | writer, from the code | holds |
| Ctrl+C says `volvel runs <id> --tenant .. --workspace ..` shows the run | packages/cli/src/model-run.ts:187 | writer, from the code | holds |
| `volvel runs <pipeline run id>` shows "Pipeline run of <model>: <status>" and a line per model; a model line with rows null and no error says "Nothing was kept." | packages/cli/src/model-run.ts:43-53,202-225 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `volvel runs <pipeline run id>` shows "Pipeline run of *model*: *status*" and a line for each model, `--json` prints `pipelineRun` and `modelRuns`; a script run's ID shows that run; `Nothing was kept.` when a model's rows were not kept and it has no error; exit 130 says `volvel runs <id> --tenant … --workspace …`; with `--to`, the path reported as not deployed is the one named | packages/cli/src/model-run.ts:43-53,107-112,187-190,202-224; packages/cli/src/cli.ts:1103-1107 | second agent, from the code, 2026-12-04 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| `--pipeline` takes the pipeline's path, which is its folder's | `packages/cli/src/model-run.ts`; `packages/cli/src/commands.ts` | writer (#686), 2026-12-10 | holds (prose only; the output was not rerun) |
