# Fact-check record: console/reference/screens/build/pipelines

Lines for the rows added or changed on 2026-12-04 are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e); the rest were current at `1b11a7d7`. Paths are under `apps/console/src`. PL = `screens/Pipelines.tsx`, PR = `pipelines/pipelineRows.ts`, KP = `kit/pipelines.tsx`. Written by the page's writer; checked by a second agent on 2026-12-04, against the code at this commit.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Title Pipelines; description line; **New model** only in a dev workspace and only with `resource:write` (not shown without it, #500); the notice says "this workspace's models" | `apps/console/src/screens/Pipelines.tsx:61-64,102` | writer (#500), 2026-12-04 | holds |
| A pipeline is a folder of models; the models in no folder are named **Top level** | PR:91-92, 188-192 | second agent, 2026-12-04 | holds |
| Search: the accessible name is "Find a pipeline", the visible placeholder is "Find by folder or model"; it matches the folder or a model's path; `?q=`; **Show** chips All, Failing, Stale or never built, Drafted with counts; `?filter=`; `?item=` | PL:28-62, 85-120; PR:206-214 | second agent, 2026-12-04 | holds |
| In a dev workspace the list is the graph with drafts | PL:43-48 | second agent, 2026-12-04 | holds |
| Failing is a failed, tests failing or blocked model; Stale or never built; Drafted counts a folder with a model a draft touches | PR:206-214; PL:109-117 | second agent, 2026-12-04 | holds |
| Columns Pipeline (folder, Draft pill, "N models", "N in a draft"), Health (worst status, "All N" or "N of M" with more than one model), Last cascade ("Never"), Started by, Kept | PL:123-180, 295-334 | second agent, 2026-12-04 | holds |
| A narrow window drops Started by and Kept (priority 3), then Last cascade (priority 2) | PL:159-176; `kit/DataTable.tsx:37,87,431-432` | second agent, 2026-12-04 | holds |
| Health and Last cascade come from the runner's records: `GET …/models/status`, read again every 10 s while the stream is not connected; a model that has not run is Never built; Last cascade is the latest start of a model's current or last run, or "Never" | `apps/console/src/screens/Pipelines.tsx:51-63,170-176,270`; `apps/console/src/pipelines/graph.ts:133-148`; `apps/console/src/pipelines/pipelineRows.ts:79-86,175-190` | second agent, 2026-12-04 | holds |
| Reading the runs takes `model_run:read` | `apps/control-plane/src/routes/pipelines.ts:520-523` | second agent, 2026-12-04 | holds. Confirmed: `Pipelines.tsx` shows `graph.error ?? deployed.error` only, so a refused `/models/status` leaves every model Never built, with no error (reported) |
| Status words and meanings; a folder shows the first, in the order failed, tests failing, blocked, stale, running, queued, paused, never built, fresh; the model's own status rule (running or queued now, then failed, tests failed, blocked, then no run: paused or never built, then paused, then stale or fresh); Stale also when past its freshness limit | `apps/console/src/kit/pipelines.tsx:100-111,118-139,147-168`; `apps/console/src/kit/status.tsx:115-123`; `apps/console/src/pipelines/graph.ts:112-114` | second agent, 2026-12-04 | holds |
| Kept: In the console, In the repository, both with counts; a model a draft removes still counts | PL:296-312; `kit/ownership.ts:14-15` | second agent, 2026-12-04 | holds |
| Started by: Schedule with its time, Inputs changed, By hand when nothing starts it | PR:189-204; PL:314-334; `kit/starts.ts:7-10` | second agent, 2026-12-04 | holds |
| A folder's name links to the graph at `pipelines/graph?folder={folder}`, the whole graph for the top level | PR:94-101; PL:125-133 | second agent, 2026-12-04 | holds |
| New model at `pipelines/new`, with `?folder=`; editor at `pipelines/edit/{path}` | PR:103-107 | second agent, 2026-12-04 | holds |
| Inspector: title the folder, eyebrow Pipeline, status with sentence, Models, Kept, Last cascade, Started by, Its models; a model's name opens the editor in a dev workspace and the graph otherwise or when a draft removes it | PL:207-295 | second agent, 2026-12-04 | holds |
| Inspector footer: **Open the graph**; **New model here** in a dev workspace only, with `resource:write` (#500) | `apps/console/src/screens/Pipelines.tsx:268-273` | writer (#500), 2026-12-04 | holds |
| Empty states: dev, production, nothing matches; both empty states say "A model keeps a table derived from others current: a daily total, a join, a clean copy. Apps, scripts and flows write the sources of truth; models write derived tables." first | `apps/console/src/screens/Pipelines.tsx:185-229` | second agent, 2026-12-04 | holds |
| Not allowed and not loaded states | PL:82, 183-184; `kit/CollectionView.tsx:45,77-79` | second agent, 2026-12-04 | holds |
| Seeing the list needs `resource:read` (both requests); New model needs `resource:write` | `apps/control-plane/src/routes/models.ts:63`; `apps/control-plane/src/routes/workspaces.ts:696`; PL `needs` prop | second agent, 2026-12-04 | holds |
| A dev workspace's list as its drafts make it: Draft marks, Removing in the inspector, Kept counts; Started by with schedule words; New model not shown without `resource:write` (#500, walked 1440/768/390), absent in production | walk on a throwaway Fernhill, 1440/768/390, light and dark, 2026-12-04 | second agent, 2026-12-04 | holds |
| A model is kept where it was last deployed from: the repository after a repository deploy or a git sync pull that changed it, the console after a deploy of its draft (#485) | `apps/control-plane/src/kernel/execution/deploy.ts` (`keptInRepository`); `apps/control-plane/src/kernel/resources.ts` (`keptInOf`); `apps/control-plane/src/model-kept.test.ts` | second agent, 2026-12-04 | holds |
| The page links the model editor, the pipeline graph, Derived tables and Runs | `packages/docs/content/console/reference/screens/build/model-editor.md`, `pipeline-graph.md`, `data/derived-table.md` | second agent, 2026-12-04 | holds |
| The screen's picture (`console/pipelines-list`) is the Sandbox list of Fernhill | `packages/docs/shots/pipelines.mjs` | second agent, 2026-12-04 | holds |
| The search box (PL:96-103) shows the placeholder "Find by folder or model"; "Find a pipeline" is only its screen-reader label | `screens/Pipelines.tsx:98-106` | second agent, 2026-12-04 | corrected: the page now names both |
| Without `model_run:read` the list shows the notice, and Health and Last cascade say "Not known", the inspector's Last cascade too; another failure shows the retry notice | apps/console/src/screens/Pipelines.tsx:138,169,188,267,293; apps/console/src/kit/pipelines.tsx:350-373 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Without `model_run:read` the notice reads "…they take the permission to see the runs of models (model_run:read) in this workspace. Ask whoever manages roles in this tenant."; Health and Last cascade say Not known | apps/console/src/kit/pipelines.tsx:350-359; apps/console/src/screens/Pipelines.tsx:138,169,188,267,293 | second agent, from the code, 2026-12-04 | corrected: the page left out "the permission to see the runs of models (" and ")" |
| Without `resource:write`, the dev empty state says "Models are added from the tenant's repository, as `<path>.model.yaml` files and `volvel deploy`, or here by someone who may change this workspace's resources. A folder of models is a pipeline." with no New model (#500) | `apps/console/src/screens/Pipelines.tsx:230-250`; walk as a member without `resource:write`, 1440/768/390 | writer (#500), 2026-12-04 | holds |

## Edits for #686 (pipelines list, lineage moved out)

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Lineage is now a page of its own, `lineage`; this page keeps the list and links to it | `packages/docs/content/console/reference/screens/build/lineage.md` | writer (#686), 2026-12-10 | holds |
| A pipeline is the models directly in one folder, with an optional `pipeline.yaml` in it | `packages/manifest/src/kinds.ts:2298`; `packages/manifest/src/files.ts:45-50` | writer (#686), 2026-12-10 | holds |
| Title **Pipelines**; sentence "Each pipeline is a set of models that build tables from other tables. Open one to see its models in order." | `screens/Pipelines.tsx:208-210` | writer (#686), 2026-12-10 | holds; walked |
| **New pipeline** asks for **Name** and **What it is for** (500 characters at most) and saves a draft of `pipeline.yaml`; a draft file with no model is refused at deploy | `screens/Pipelines.tsx:788-870`; `packages/manifest/src/bundle-check.ts:652`; `packages/cli/src/build.test.ts:692` | writer (#686), 2026-12-10 | holds (the refusal also run with `volvel build`) |
| Chips **All**, **Needs attention**, **Has drafts**; the box "Find a pipeline, model or table" | `screens/Pipelines.tsx:255-280` | writer (#686), 2026-12-10 | holds; walked |
| Columns **Pipeline**, **Models**, **Starts**, **Last run**, **Next run**, **Lives in**; Next run and Lives in drop at narrow widths | `screens/Pipelines.tsx:347-362` | writer (#686), 2026-12-10 | holds; walked |
| **Lives in** says Repository, Console or Both | `kit/status.tsx:341-344` | writer (#686), 2026-12-10 | holds; walked (supplies and docswalk say Console) |
| Empty states: "No pipelines yet" with New pipeline and Model, and "Or write `<pipeline>/<model>.model.yaml` …"; production's "Pipelines reach a production workspace by promotion…" | `screens/Pipelines.tsx:296-324` | writer (#686), 2026-12-10 | holds |
| "No pipeline matches" with "Nothing is named …", "No model needs attention: none failed, and none is behind.", "No pipeline has a draft." and **Show every pipeline** | `screens/Pipelines.tsx:326-345` | writer (#686), 2026-12-10 | holds |
| The models at the top are one group, **Not in a pipeline**, with no **Open** | `pipelines/Lineage.tsx:594,680`; `screens/Pipelines.tsx` (`PipelineRows`) | writer (#686), 2026-12-10 | holds |
| A pipeline's page is `pipeline-page`; the old link `pipeline-graph` is gone | `packages/docs/content/console/reference/screens/build/pipeline-page.md` | writer (#686), 2026-12-10 | holds |
| The Sub-pipelines section (#764): a sub-pipeline is a row inside its parent's, after its models; the count of sub-pipelines; indent, two steps at most on a phone; a title with its path beside; a search opens the pipelines above what it finds; `?open=` kept through a reload | `screens/Pipelines.tsx` (`PipelineRows`, `childrenOf`), `pipelines/pipelineRows.ts`; `PipelinesList.test.tsx` (#764 test) | writer, run on the instance 2026-12-13 (revenue/forecast on Fernhill) | holds |

### #768 part two, 2026-12-13, writer

Lines are current at `origin/main` `19dcc7e0b`. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` where the result says ran or walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline is a folder of models; its optional `folder.yaml` gives the title and the description | decision 0031 §7; `apps/control-plane/src/kernel/pipelines.ts` | writer (#768), 2026-12-13 | holds |
| **New pipeline**: the Name hint, **What it is for**, **Create draft and open**, saved as a draft of `folder.yaml`; the empty-folder refusal's words | `screens/Pipelines.tsx:930-975`; `packages/manifest/src/files.test.ts:962` | writer (#768), 2026-12-13 | holds |
| The search matches a pipeline's path and description, and a model's path, what it reads and runs after, and the table it copies, spelled nearly so | `pipelines/pipelineRows.ts:389-401`; `screens/Pipelines.tsx:156-167` | writer (#768), 2026-12-13 | holds |
| **Pipeline** column: the title (or the path), the path beside it, "N sub-pipelines", **Draft**, the description; a phone's shorter path | `screens/Pipelines.tsx:586-625` | writer (#768), 2026-12-13 | holds; the picture `console/pipelines-list` |
| **Models** counts the pipeline's own models | `screens/Pipelines.tsx` (`StatusDots models={row.models}`) | writer (#768), 2026-12-13 | holds; walked (`revenue`: 3 models, Forecast 1) |
| **Both**'s tooltip, "…, its folder.yaml among them" | `screens/Pipelines.tsx:748` | writer (#768), 2026-12-13 | holds |
| The two empty states of a search and of a filter | `screens/Pipelines.tsx:362-378` | writer (#768), 2026-12-13 | holds |
| The picture `console/pipelines-list` re-taken: Revenue open with its 3 models and Forecast | `packages/docs/shots/pipelines.mjs` | writer (#768), 2026-12-13 | holds; taken and looked at, light and dark |
