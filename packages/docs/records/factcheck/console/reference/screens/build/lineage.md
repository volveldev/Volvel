# Fact-check record: console/reference/screens/build/lineage

## Lineage as a page of its own (#686)

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Lineage is the second view of the Pipelines screen; **List** and **Lineage** switch it, in the address (`?view=`) and kept for each tenant | `pipelines/PipelinesView.tsx:8-25,49`; `pipelines/PipelinesScreen.tsx:25-31` | writer (#686), 2026-12-10 | holds; walked |
| Title **Pipelines**, with the sentence "Every pipeline in this workspace as a lane, with the tables they read. Open a lane to see its models." | `pipelines/Lineage.tsx:193-196` | writer (#686), 2026-12-10 | holds; walked |
| The line of facts is the list's (pipelines and models, worst status) | `pipelines/Lineage.tsx:208-217` | writer (#686), 2026-12-10 | holds; walked ("5 pipelines", "8 models", "Paused 3 of 8") |
| **New pipeline** and **Model** are shown in a dev workspace to someone with `resource:write` | `pipelines/Lineage.tsx:109-110,171-185` | writer (#686), 2026-12-10 | holds |
| **Find a pipeline, model or table** marks matches, says how many, `?q=`; "No pipeline, model or table here is called …" with **Clear the search** | `pipelines/Lineage.tsx:89,249-280` | writer (#686), 2026-12-10 | holds |
| Columns **Tables and sources** and **Pipelines**; a card per table or data source's table with "Table · N rows", "Table · Not in this workspace", "Data source · *source*" and "Not set up here" | `pipelines/Lineage.tsx:332-336,475-481` | writer (#686), 2026-12-10 | holds; walked ("Table · 2,761 rows", "Data source · old-records") |
| A lane: head is a button that opens and closes it; model count, status or **Paused**, **Draft** mark, **Open pipeline**; the models in no pipeline are the lane **Not in a pipeline** with "No pipeline page" | `pipelines/Lineage.tsx:594-682` | writer (#686), 2026-12-10 | holds; walked |
| Under the head, the pipeline's description | `pipelines/Lineage.tsx:683-687` | writer (#686), 2026-12-10 | holds; walked (the four `pipeline.yaml` sentences) |
| A closed lane has a chip per model, arrow keys move between them; an open lane a card per model; the open lanes are `?open=` | `pipelines/Lineage.tsx:90-94,694-751` | writer (#686), 2026-12-10 | holds |
| At a tablet's width the tables are chips above the lanes and each lane says what it reads ("Reads …") | `pipelines/Lineage.tsx:310,455-470,552-562` | writer (#686), 2026-12-10 | holds |
| On a phone it opens as the list, with "Lineage is wider than this screen, so the pipelines are listed." and **Show lineage** | `pipelines/PipelinesScreen.tsx:36-57` | writer (#686), 2026-12-10 | holds |
| States: "Loading the pipelines' lineage", "No pipelines yet", the runs-not-read notice, the error state | `pipelines/Lineage.tsx:206-232` | writer (#686), 2026-12-10 | holds |
| Statuses need `model_run:read`; the lane list needs `resource:read` | `pipelines/Lineage.tsx:101-104`; `apps/control-plane/src/routes/pipelines.ts` (`/models/status`) | writer (#686), 2026-12-10 | holds |
| The picture `console/pipelines-lineage` is Fernhill's sandbox lineage | `packages/docs/shots/pipelines.mjs` | writer (#686), 2026-12-10 | to check when the lead's shots are in |

### #768 part two, 2026-12-13, writer

Lines are current at `origin/main` `19dcc7e0b`. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` where the result says ran or walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A lane's name: the title with the titles above it ("Revenue › Forecast"), the path in mono; untitled by path | `pipelines/subPipelines.ts:43-53`; `pipelines/Lineage.tsx:582-632` | writer (#768), 2026-12-13 | holds; the picture `console/pipelines-lineage` |
| Lanes are pipelines with models of their own, in the order of the tree | `pipelines/lineage.ts:72-98`; `pipelines/frames.ts:22-30` | writer (#768), 2026-12-13 | holds |
| A lane is **Paused** when its folder, or one above it, is paused | `pipelines/lineage.ts:123`; `pipelines/Lineage.tsx:636` | writer (#768), 2026-12-13 | holds |
| The description is the `folder.yaml`'s | `pipelines/Lineage.tsx:657` | writer (#768), 2026-12-13 | holds |
