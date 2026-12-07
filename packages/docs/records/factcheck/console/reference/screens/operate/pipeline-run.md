# Fact-check record: console/reference/screens/operate/pipeline-run

Lines are current at commit `551a5f90` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths are under the repository root. PRP = `apps/console/src/pipelines/PipelineRunPage.tsx`, RUNS = `apps/console/src/pipelines/runs.ts`, AGAIN = `apps/console/src/screens/runAgain.ts`, KERNEL = `apps/control-plane/src/kernel/pipelines.ts`. Written by the page's writer; "Checked by" says how the writer checked it, and a second agent has not yet. The walk: a run of `revenue/daily_by_clinic` with what reads it, in Sandbox of a Fernhill seed at `http://localhost:8410`, as Maya Brooks, at 1440 and 390 px. The run succeeded, so the failure texts are read from the code.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The page is at `pipeline-runs/<id>` and `pipeline-runs/<id>/models/<model run id>` | `apps/console/src/screens/Tenant.tsx:718-730` | writer, in a browser | holds |
| Not found says "Go to the runs of models" | PRP:110-112 | writer, from the code | holds |
| Header: model link, state, elapsed time, started by, version, "This model alone" or "Asked for ...", **Retry of a run** link | PRP:322-345; RUNS:68-73 | writer, in a browser (all but Retry of a run) | holds |
| **Cancel run** while the run has not finished; its question, buttons and notice | PRP:236,243-256,349-355; RUNS:76-77 | writer, from the code | holds |
| **Re-run** menu once ended, with **Retry what failed (N models)…** only when a model failed, failed its tests, was blocked or was canceled, and **Again, as asked…** | PRP:237,356-389; RUNS:90-95 | writer, in a browser (the menu showed only **Again, as asked…** for a run that succeeded) | holds |
| **Copy as curl: run this again as asked** | PRP:391-394; AGAIN:183-184 | writer, from the code | holds |
| Controls disabled without `model_run:write`, with the reason | PRP:235,348-357,712-713 | writer, from the code | holds |
| Palette commands under This run | PRP:260-321 | writer, from the code | holds |
| Failure notice "Failed at *model*:" and **Show *model***; other errors shown, blue when canceled | PRP:141-163 | writer, from the code | holds |
| The address names a model run not in the run: notice | PRP:135-140 | writer, from the code | holds |
| List and Graph tabs from the tablet width, kept as `?view=`; list only on a phone; "Views of this run" | PRP:106-108,167-201 | writer, in a browser (390 px showed no tabs; 1440 px showed List and Graph) | holds |
| Beside the model chosen from 1920 px | PRP:165 (`3xl:grid`) | writer, from the code | holds |
| Model chosen when the address names none | PRP:79-86 | writer, from the code | holds |
| List columns and their words; "After *models*"; "None ran"; "No model to run" | PRP:421-496 | writer, in a browser | holds |
| Columns dropped when narrow: Tests first, then Rows written and Took | PRP:466-492 (priority 3, 2, 2); `apps/console/src/kit/DataTable.tsx:431-432` | writer, from the code | holds |
| Graph card words: "Running", "Waiting its turn", "Waiting for its inputs", "Queued", "Took ...", "Did not run", "Nothing written yet", "No tests ran" | PRP:403-418,547-554 | writer, from the code | holds |
| The line under the graph | PRP:601-604 | writer, from the code | holds |
| Standing notices by state | PRP:610-665 | writer, from the code | holds |
| Model panel: **Open the model**, **Open its table**, **Retry this model**, **Retry from here (N models)** once the run has ended and others read the model | PRP:683-690,700-728 | writer, in a browser (**Retry this model**, **Retry from here (2 models)**) | holds |
| **Queued**, **Started**, **Finished**, **Took**, **Writes** | PRP:729-751 | writer, in a browser | holds |
| Rows: **Read** by input, **Its SELECT gave**, **Written**; the three alternative sentences | PRP:752-801 | writer, in a browser (Read, Its SELECT gave, Written) | holds |
| Tests: each test with its rows; the three alternative sentences | PRP:802-825 | writer, in a browser (tests listed, each **Passed**) | holds |
| **The statement that ran**, **Copy the statement**, and the two alternative sentences | PRP:826-849 | writer, in a browser | holds |
| Retry dialog titles, text and buttons | AGAIN:137-155 | writer, from the code | holds |
| The retry starts a new run and opens its page | AGAIN:156-158; PRP:238 | writer, from the code | holds |
| What each retry choice runs: same request; models in `failed`, `tests_failed`, `blocked`, `cancelled`; one model; one model and what reads it | KERNEL:478-545 | writer, from the code | holds |
| Live: asked again every 3 s while the stream is down | PRP:99-103 | writer, from the code | holds |
| Queued notice names the workspace's limit, set under Model runs at once | PRP:656-661; `apps/console/src/screens/Environments.tsx:373-385` | writer, from the code | holds |
| Reached from the run log row, **Open full view**, **Open the run**, History's time, audit, the assistant's card, pins and recents | `apps/console/src/screens/Runs.tsx:212,1297`; `apps/console/src/pipelines/PipelineGraph.tsx:508`; `apps/console/src/pipelines/DerivedTable.tsx:274`; `apps/console/src/screens/Audit.tsx:139`; `apps/console/src/assistant/ActionCard.tsx:146`; PRP:105,313-319 | writer, from the code | holds |
| Permissions: the controls need `model_run:write` | PRP:235,681; `apps/control-plane/src/routes/pipelines.ts:429-431` | writer, from the code | holds |
| Permissions: see the page and each model run need `model_run:read` | `apps/control-plane/src/routes/pipelines.ts:364-366` | writer, from the code | holds |
| For a run whose tests failed, Rows shows what was read and "Its SELECT gave", and Written says "Nothing was kept: its tests failed, and its table holds the rows it had." | apps/console/src/pipelines/PipelineRunPage.tsx:780-791; apps/console/src/pipelines/DerivedTable.tsx:120-128 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Copy as curl sends the retry call with an empty `{}` body (the same request again) | apps/console/src/screens/runAgain.ts:183; apps/console/src/kit/copy.tsx:84-91 | second agent, from the code, 2026-12-04 | corrected: the page said "no body"; the curl has `-d '{}'` |
| A control held back says "It needs `model_run:write`." and whom to ask | apps/console/src/kit/Can.tsx:303; apps/console/src/api.ts:7-8 | second agent, from the code, 2026-12-04 | corrected: the page said the line says what the permission lets a person do, then its name |
| Header, failure notice, tabs from 768 px (`WIDE.rail`) and the list only below, side by side from 1920 px (`--breakpoint-3xl: 120rem`), the model chosen by default, list columns and drop order, graph words, standing notices, model panel rows, the retry choices and their dialogs (`Retry what failed?`, `Run X again?`, `Retry X?`, `Retry X and what reads it?`), Retry from here shown for 2 or more models, the API retry choices | apps/console/src/pipelines/PipelineRunPage.tsx:79-86,99-108,141-201,236-394,421-859; apps/console/src/kit/layout.tsx:40; apps/console/src/screens/runAgain.ts:127-161; apps/control-plane/src/kernel/pipelines.ts:480-545 | second agent, from the code, 2026-12-04 | holds |
| The queued notice and the workspace's Model runs at once | apps/console/src/pipelines/PipelineRunPage.tsx:656-661; apps/console/src/screens/Environments.tsx:373-391 | second agent, from the code, 2026-12-04 | holds |

## The console's partitions (#529, merged as #567)

Checked by the writer on 2026-12-06, from the code merged from `main` and the walk instance of #532. No second agent: the owner asked that this build start no helpers.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Partitions** (By day, By week, Monday to Sunday, By month), **Keep only recent partitions**, **Keep the last**; offered only when they apply, saying why | `apps/console/src/pipelines/ModelSettings.tsx:1100-1230`; `.changeset/pipelines-529.md` | writer, 2026-12-06 | holds |
| The **Partitions** tab, `?view=partitions`, `&through=`, **Newer**, **Older**, **All**, **Only failed**, `&only=failed`, `&cell=` | `apps/console/src/screens/Data.tsx:2096-2167`; `apps/console/src/pipelines/DerivedPartitions.tsx:49-124`; `apps/console/src/pipelines/PartitionGrid.tsx:152-153` | writer, 2026-12-06 | holds |
| "Cut by month on day…"; "No partition built in these days"; "Inputs changed since its last run" | `apps/console/src/pipelines/DerivedPartitions.tsx:124,151`; `apps/console/src/pipelines/PartitionGrid.tsx:83-93` | writer, 2026-12-06 | holds |
| The states of the legend; a cell named model, partition, state | `apps/console/src/kit/pipelines.tsx` (`partitionState`); `apps/console/src/pipelines/PartitionGrid.tsx:562`; walk (the picture) | writer, 2026-12-06 | holds |
| Keyboard: arrows, Home, End, Enter, Space, Escape, Shift for a range | `.changeset/pipelines-529.md`; `apps/console/src/pipelines/PartitionGrid.tsx` | writer, 2026-12-06 | holds |
| **Open its last run**, **Run it…**, **Run it and what reads it…**, **Run these N partitions…**, preview first, from 768 px; a list below | `apps/console/src/pipelines/PartitionGrid.tsx:698-717,748-788` | writer, 2026-12-06 | holds |
| The **Slices** tab of a backfill's run page, "The slices of this backfill, by model" | `apps/console/src/pipelines/PipelineRunPage.tsx:121-235` | writer, 2026-12-06 | holds |
| March and April 2023 Succeeded on the tab after a backfill | `e2e/pipelines-ingestion.spec.ts` (passed on the walk instance) | writer, 2026-12-06 | holds |
