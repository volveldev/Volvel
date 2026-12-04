# Fact-check record: console/reference/screens/build/pipelines

Lines are current at commit `1b11a7d7` (branch feat/405-build-pipelines, with the uncommitted changes of issue #405), 2026-12-04. Paths are under `apps/console/src`. PL = `screens/Pipelines.tsx`, PR = `pipelines/pipelineRows.ts`, KP = `kit/pipelines.tsx`. Written by the page's writer; a second agent has not checked it yet.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Title Pipelines; description line; **New model** only in a dev workspace; `resource:write` is needed and the notice says "this workspace's models" | PL:81-84 | writer, from the code | holds |
| A pipeline is a folder of models; the models in no folder are named **Top level** | PR:91-92, 188-192 | writer, from the code | holds |
| Search "Find a pipeline" matches the folder or a model's path; `?q=`; **Show** chips All, Failing, Stale or never built, Drafted with counts; `?filter=`; `?item=` | PL:28-62, 85-120; PR:206-214 | writer, from the code | holds |
| In a dev workspace the list is the graph with drafts | PL:43-48 | writer, from the code | holds |
| Failing is a failed, tests failing or blocked model; Stale or never built; Drafted counts a folder with a model a draft touches | PR:206-214; PL:109-117 | writer, from the code | holds |
| Columns Pipeline (folder, Draft pill, "N models", "N in a draft"), Health (worst status, "All N" or "N of M" with more than one model), Last cascade ("Never"), Started by, Kept | PL:123-180, 295-334 | writer, from the code | holds |
| A narrow window drops Started by and Kept (priority 3), then Last cascade (priority 2) | PL:159-176; `kit/DataTable.tsx:37,87,431-432` | writer, from the code | holds |
| Runs are not recorded yet: every model Never built, last cascade null | PR:9-11, 76-85, 138-139, 183 | writer, from the code | holds |
| Status words and meanings; a folder shows the first of failed, tests failing, blocked, running, queued, stale, never built, paused, fresh | KP:117-127, 146-167; `kit/status.tsx:115-123` | writer, from the code | holds |
| Kept: In the console, In the repository, both with counts; a model a draft removes still counts | PL:296-312; `kit/ownership.ts:14-15` | writer, from the code | holds |
| Started by: Schedule with its time, Inputs changed, By hand when nothing starts it | PR:189-204; PL:314-334; `kit/starts.ts:7-10` | writer, from the code | holds |
| A folder's name links to the graph at `pipelines/graph?folder={folder}`, the whole graph for the top level | PR:94-101; PL:125-133 | writer, from the code | holds |
| New model at `pipelines/new`, with `?folder=`; editor at `pipelines/edit/{path}` | PR:103-107 | writer, from the code | holds |
| Inspector: title the folder, eyebrow Pipeline, status with sentence, Models, Kept, Last cascade, Started by, Its models; a model's name opens the editor in a dev workspace and the graph otherwise or when a draft removes it | PL:207-295 | writer, from the code | holds |
| Inspector footer: **Open the graph**; **New model here** in a dev workspace only | PL:222-236 | writer, from the code | holds |
| Empty states: dev, production, nothing matches | PL:185-215 | writer, from the code | holds |
| Not allowed and not loaded states | PL:82, 183-184; `kit/CollectionView.tsx:45,77-79` | writer, from the code | holds |
| Seeing the list needs `resource:read` (both requests); New model needs `resource:write` | `apps/control-plane/src/routes/models.ts:63`; `apps/control-plane/src/routes/workspaces.ts:696`; PL `needs` prop | writer, from the code | holds |
| A dev workspace's list as its drafts make it: Draft marks, Removing in the inspector, Kept counts; Never built and Never everywhere; Started by with schedule words; New model grayed for none, absent in production | walk on a throwaway Fernhill, 1440/768/390, light and dark, 2026-12-04 | writer, run on the instance | holds |
| A model is kept where it was last deployed from: the repository after a repository deploy or a git sync pull that changed it, the console after a deploy of its draft (#485) | `apps/control-plane/src/kernel/execution/deploy.ts` (`keptInRepository`); `apps/control-plane/src/kernel/resources.ts` (`keptInOf`); `apps/control-plane/src/model-kept.test.ts` | writer, from the code and its tests | holds |
