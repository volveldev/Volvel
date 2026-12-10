# Fact-check record: console/how-to/pipelines/write-a-model-in-the-console

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/write-a-model-in-the-console.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Model** opens the dialog **New model**; three cards: **SQL** "A SELECT over this workspace's tables.", **Code** "TypeScript that yields rows.", **Copy a table** "From a data source, so SQL can join it." | CO/screens/Pipelines.tsx:185; CO/pipelines/NewModel.tsx:75, 81, 87 | writer, walked 2026-12-10 | holds |
| **Code** is grayed without `code:write`: "Writing code here takes code:write" | CO/pipelines/NewModel.tsx:193 | writer, walked 2026-12-10 | holds |
| The pipeline at the foot: **Pick a pipeline**, a menu with the workspace's pipelines, **Not in a pipeline** and **New pipeline…**; New pipeline writes no file | CO/pipelines/NewModel.tsx:321, 361; `develop/reference/pipelines/models-in-detail.md` (A pipeline's file) | writer, walked 2026-12-10 | holds |
| "Builds the table revenue/paid_by_clinic." | CO/pipelines/NewModel.tsx:703 | writer, walked 2026-12-10 | holds |
| **Create draft and open**; "*path* is made as a draft."; the editor opens with **Draft, never deployed** and `select * from` | CO/pipelines/NewModel.tsx:533; CO/pipelines/ModelRail.tsx:376 | writer, walked 2026-12-10 | holds |
| A name that is taken says "*path* is taken. Try *name*_2."; a path takes lowercase letters, digits, `-` and `_` | CO/pipelines/newModel.ts:187-188 | writer, walked 2026-12-10 | holds |
| The check line says **Checks pass**, or "N problem(s)" | CO/screens/ModelEditor.tsx:1771 | writer, walked 2026-12-10 | holds |
| **Preview** or Ctrl+Enter, "3 rows", the rows `northside`, `riverside`, `hilltop`; "A preview stops after 15 seconds" | seen in the run; `content/console/reference/screens/build/model-editor.md` (Preview) | writer, walked 2026-12-10 | holds |
| Autosave: a change is saved to the draft with no **Save** button | CO/screens/ModelEditor.tsx (the draft badge **Saving…**); seen in the run | writer, walked 2026-12-10 | holds |
| The description under the name: "Say what this table holds" | CO/screens/ModelEditor.tsx:1034 | writer, walked 2026-12-10 | holds |
| The rail's **How it updates** says "Rebuilds the whole table."; **Columns** "3 columns, 0 described"; **Tests** "No tests" | CO/pipelines/ModelRail.tsx; seen in the run | writer, walked 2026-12-10 | holds |
| **Deploy draft** asks "Deploy revenue/paid_by_clinic?", "It is made, and its table with it. It becomes a version of this workspace, alone: your other drafts stay drafts.", then **Deploy**; "Deployed *path* as version N." | CO/pipelines/ModelRun.tsx:302-316; seen in the run | writer, walked 2026-12-10 | holds |
| The review lists the draft under MODELS and says "Deploying creates 1, changes 0 and removes 0." | CO/screens/Release.tsx; seen in the run (a removal showed "creates 0, changes 0 and removes 2") | writer, walked 2026-12-10 | holds |
| A derived table's page says "Built by … Change the model, not the rows." | CO/kit/pipelines.tsx:279 | writer, walked 2026-12-10 | holds |
| **File** shows `platform/<path>.model.yaml` read only; the YAML example is the shape the console wrote (`schemaVersion`, `body.sql`, `body.description`) | seen in the run (File view of `docswalk/paid_by_clinic`) | writer, walked 2026-12-10 | holds |
| **Preview** is disabled without `sql:read`; the checks still run | `content/console/reference/screens/build/model-editor.md` (States, No `sql:read`) | writer, walked 2026-12-10 | holds |
