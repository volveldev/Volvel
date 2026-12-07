# Fact-check record: console/reference/screens/build/pipeline-graph

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths are under `apps/console/src`. PG = `pipelines/PipelineGraph.tsx`, FC = `screens/FlowCanvasParts.tsx`, GR = `pipelines/graph.ts`. Written by the page's writer; checked by a second agent on 2026-12-04, against the code at this commit. The walk: Sandbox of a Fernhill seed at `http://localhost:8410`, as Maya Brooks, 1440 and 390 px. The Run sheet was opened and closed; nothing was run.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Address `pipelines/graph`; title "Pipeline graph" or "Pipeline {folder}" (`?folder=`); help is the section's `build-pipelines` | PG:460; `screens/Tenant.tsx:757-764`; `nav.ts:133,363-364` | second agent, 2026-12-04 | holds |
| Opened from a folder's name, Open the graph, Run from the graph…, a model's name in production | `pipelines/pipelineRows.ts:94-107`; `screens/Pipelines.tsx:136-140,222-236,252-262`; `pipelines/ModelSettings.tsx:950-955` | second agent, 2026-12-04 | holds |
| Toolbar: What the graph shows (Deployed / With drafts, dev only, `?show=drafts`), View (Graph / List from 768 px, `?view=`), Find a model or a table (`?q=`), Which models (All / Only failing or stale with counts, `?only=attention`), Show all, Collapse every folder / Open every folder | PG:226-244,619-700; `kit/layout.tsx:40` | second agent, 2026-12-04 | holds |
| Only failing or stale keeps Failed, Tests failing, Blocked and Stale; it is not offered when the runs cannot be read, and `?only=attention` then shows every model (#500) | GR:411-417; `apps/console/src/pipelines/PipelineGraph.tsx:276-281,600-615` | writer (#500), 2026-12-04 | holds |
| Cards: model (what starts it, path, Draft mark, how it writes, status, rows or "No table yet", tests or "No tests", ownership tag, status-colored edge, dashed when only a draft); table ("Table · N rows" or "Not a table in this workspace"); folder open (box, Collapse); folder collapsed ("N models, collapsed", worst status, Open) | FC:417-640; GR:642-651 | second agent, 2026-12-04 | holds |
| More than 200 models (LARGE, counted on models) opens with the folders collapsed; more than 200 nodes (models and tables) is laid out in a worker; a graph opened on a folder collapses the others | GR:505; PG:117-143,304-310 | second agent, 2026-12-04 | corrected: the page said both were counted in nodes; folders collapse above 200 models |
| The canvas has zoom in, zoom out, fit and a map toggle ("Map of the graph"); scrolling does not zoom | `screens/CanvasFrame.tsx:96-128`; PG:797-815 | second agent, 2026-12-04 | holds |
| Legend: Reads line; Only in a draft and A model only a draft makes (drafts); Outside what is highlighted (search or run choice); "A card's edge is in its status's colour" | PG:942-990 | second agent, 2026-12-04 | holds |
| List columns Model, Folder, Status, Reads, Read by, Last run; Folder and Last run priority 3, Reads and Read by priority 2; empty "No model matches" | PG:1010-1090 | second agent, 2026-12-04 | holds |
| Last run in the list and drawer is the time of day today and the date otherwise; "Never" in the list | `ListScreen.tsx:645`; `kit/format.ts:37-40`; PG:1077-1087,1166-1168 | second agent, 2026-12-04 | holds |
| Drawer of a model: tags, status with sentence, error, description, Last run, Next run, Folder, Writes, Rows, Tests, Starts, Reads, Read by, neighborhood (Levels up and down 1, 2, 3, All; Focus here), Collapse the folder, Schedule (Pause, Resume, Pause the folder, Resume the folder, holds by workspace and instance), Run | PG:1096-1312 | second agent, 2026-12-04 | holds |
| Run section: Run…, Run with what reads it…, Run from here to…; "No model reads it, so it runs alone."; the draft-only note; shown from 768 px | PG:1255-1308 | second agent, 2026-12-04 | holds |
| Footer: Open editor; Open its table (when it has rows); a table's Open the table; a folder's Open the folder / Collapse the folder | PG:660-672,1312-1332 | second agent, 2026-12-04 | holds |
| Table drawer: where kept, Rows ("Unknown" when not known), Read by, the missing-table notice | PG:1225-1250 | second agent, 2026-12-04 | holds |
| Folder drawer: "N models in this folder, in the order they run.", pause button, each model with its status | PG:1337-1378 | second agent, 2026-12-04 | holds |
| Run choice: the notice "Run from … to the models you choose", Cancel, What this run changes opening "Run from here to the models chosen" | PG:704-745 | second agent, 2026-12-04 | holds |
| Run sheet: titles "Run this model", "Run with what reads it"; summary "This run changes" / "This run and the models after it change"; Rebuilt from scratch; Run / Run N models / Starting…; Close; the drafts line; the refusal in the sheet; toast "Started a run of N models." with Open the run | PG:373-410,816-885; `kit/pipelines.tsx:421-460` | second agent, 2026-12-04 | holds |
| Open the run goes to `pipeline-runs/{id}`, which opens the run in Runs | `screens/Tenant.tsx:714-720` | second agent, 2026-12-04 | holds |
| Pause and resume toasts; a pause holds the schedule and inputs-changed starts; a person's Run still runs | PG:367-385,1380-1465 | second agent, 2026-12-04 | holds |
| States: loading, errors ("the pipeline graph", "the graph with its drafts"), the runs-not-read notice, No models yet / No models, deployed or in a draft, filtered, laying out | PG:326-352,603-612,637-651,704-780 | second agent, 2026-12-04 | holds |
| Statuses follow the stream and are read every 10 s while it is down | PG:264-266 | second agent, 2026-12-04 | holds |
| `resource:read` for the graph | `apps/control-plane/src/routes/models.ts:79-82` | second agent, 2026-12-04 | holds |
| `model_run:read` for statuses, `model_run:write` for runs, `trigger:write` for pauses | `apps/control-plane/src/routes/pipelines.ts:260,523,716,770`; PG:267-270,91-95 | second agent, 2026-12-04 | holds |
| The picture `console/pipeline-graph` is the revenue folder opened | `packages/docs/shots/pipelines.mjs` | second agent, 2026-12-04 | holds |
| The drawer's neighborhood heading is "Show only its neighbourhood" (British spelling in the console) | PG:1234 | second agent, 2026-12-04 | holds as the screen spells it; reported as a spelling to fix in the console |
| Find a model or a table matches the path or folder only (not what a model reads) | GR:420-424 | second agent, 2026-12-04 | holds |
| Pause, Resume buttons and "Pausing takes `trigger:write`" | PG:96,267-269,1450-1465; `apps/control-plane/src/routes/pipelines.ts:716,770` | second agent, 2026-12-04 | holds |
| A starts-line on a card joins a model's starts with " · ": "By hand", "On schedule …", "When its inputs change" | `screens/FlowCanvasParts.tsx:487`; GR:641-651 | second agent, 2026-12-04 | holds |
| Run sheet button reads "Run" or "Run N models" (more than one), "Starting…" while it starts; the drawer's Folder fact reads "At the top" for no folder | PG:864-870,1180 | second agent, 2026-12-04 | holds |

## Open the run (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| After **Run**, "Started a run of N models." with **Open the run** opening `pipeline-runs/<id>`, the pipeline run page | apps/console/src/pipelines/PipelineGraph.tsx:505-509 | writer, from the code | holds |
| The drawer's section is labeled "Show only its neighborhood" | apps/console/src/pipelines/PipelineGraph.tsx:1260-1261 | writer, from the code | holds |
| Without `model_run:read` the graph shows "Each model's status and last run are not shown: they take model_run:read in this workspace. Ask whoever manages roles in this tenant."; a failed read says "The runs of these models could not be read, so their statuses are not known. Try again." with Try again; each status then reads Not known | apps/console/src/kit/pipelines.tsx:350-373; apps/console/src/pipelines/PipelineGraph.tsx:638,1091 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The Run sheet's refusal reads "Starting a run of a model takes the permission to run models (model_run:write) in this workspace. Ask whoever manages roles in this tenant." | apps/console/src/pipelines/PipelineGraph.tsx:94; apps/console/src/kit/Can.tsx:214-221 | second agent, from the code, 2026-12-04 | corrected: the page quoted "…needs the model_run:write permission in this workspace." |
| Without `model_run:read` the notice reads "…they take the permission to see the runs of models (model_run:read) in this workspace. Ask whoever manages roles in this tenant.", with no button; another failure says "…so their statuses are not known. Try again." with Try again; the list says Not known | apps/console/src/kit/pipelines.tsx:350-373; apps/console/src/pipelines/PipelineGraph.tsx:638,1085-1092 | second agent, from the code, 2026-12-04 | corrected: the page left out "the permission to see the runs of models (" and ")" |
| The drawer says "Show only its neighborhood"; Open the run opens the pipeline run page | apps/console/src/pipelines/PipelineGraph.tsx:1261,523 | second agent, from the code, 2026-12-04 | holds |
| A data source's table card says "*source* · Not set up here" with a warning mark, and an extract's drawer says the source is not set up, its runs fail and the models that read it are not run, with a link to Data sources (#574) | apps/console/src/screens/FlowCanvasParts.tsx:600-630; apps/console/src/pipelines/ExtractEditor.tsx:126-135; apps/console/src/PipelineGraph.test.tsx | builder, from the code and the walk, 2026-12-06 | holds |
