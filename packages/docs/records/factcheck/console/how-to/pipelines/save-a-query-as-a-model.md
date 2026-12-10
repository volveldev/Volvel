# Fact-check record: console/how-to/pipelines/save-a-query-as-a-model

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/save-a-query-as-a-model.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| Queries has **Save ▾** (the button "Save") with **Save query…** ("Keep it under Saved queries to run again.") and **Save as a model…** ("Builds a table from it and keeps it current in a pipeline.") | CO/screens/Queries.tsx:708-735; seen in the run | writer, walked 2026-12-10 | holds |
| The menu says "Write the query first." for an empty query and "A model's SQL takes no parameters, and this query has N parameters." for one with parameters | CO/screens/Queries.tsx:643-655; not seen in the run | writer, walked 2026-12-10 | holds |
| The dialog **Save as a model** shows the SQL read only; **Pipeline** lists the pipelines and marks the guessed one "vetbase · where the table it reads is built", **Not in a pipeline**, **New pipeline…** | CO/pipelines/NewModel.tsx:997; seen in the run | writer, walked 2026-12-10 | holds |
| "The query stays as it is. The model is a copy of its SQL that builds vetbase/visits_by_clinic and runs after vetbase/daily_visits." | CO/pipelines/NewModel.tsx:1020; seen in the run (with `docswalk/visits_by_clinic`) | writer, walked 2026-12-10 | holds |
| **Create draft and open**: "*path* is made as a draft. The query is as it was."; the editor opens on the model | CO/pipelines/NewModel.tsx:936; seen in the run | writer, walked 2026-12-10 | holds |
| A taken name: "*path* is taken. Try *name*_2." | CO/pipelines/newModel.ts:188 | writer, walked 2026-12-10 | holds |
| The model's path is `<pipeline>/<name>`; a model's table is named in SQL by its path in quotation marks | seen in the run (`"vetbase/daily_visits"`); examples/fernhill/platform/revenue/clinic_summary.model.yaml:11 | writer, walked 2026-12-10 | holds |
