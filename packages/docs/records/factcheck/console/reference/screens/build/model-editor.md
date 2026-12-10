# Fact-check record: console/reference/screens/build/model-editor

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths are under `apps/console/src`. ME = `screens/ModelEditor.tsx`, MS = `pipelines/ModelSettings.tsx`, MP = `pipelines/ModelPreview.tsx`, MC = `apps/control-plane/src/routes/models.ts`. A line range marked `~` is the neighborhood of the code, not an exact range. Written by the page's writer; checked by a second agent on 2026-12-04, against the code at this commit. The walk: Sandbox of a Fernhill seed at `http://localhost:8410`, as Maya Brooks, 1440 and 390 px, on `revenue/daily_by_clinic` (kept in the repository) and on a draft model another helper made.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The editor opens at `pipelines/new` and `pipelines/edit/{path}`; a production workspace shows the model read only with the notice "Models are written in a dev workspace and promoted to this one, so they are not changed here." | `screens/Tenant.tsx:745-755`; ME:471-474 | second agent, 2026-12-04 | holds |
| Opens from New model, a model's name in the inspector, Open editor on the graph, New model reading this on a table | `pipelines/pipelineRows.ts:103-114`; `screens/Pipelines.tsx:253-262`; `pipelines/PipelineGraph.tsx:1313-1326`; `screens/Data.tsx:2131-2136`; `kit/objects.tsx:65` | second agent, 2026-12-04 | holds |
| F1 opens `build-pipelines`: the editor is not in `EDITORS`, so it takes its section's help | `nav.ts:133,335-346` | second agent, 2026-12-04 | holds |
| New model fields: Pipeline (None: at the top, folders, A new folder…), Folder, Name, Reads (No table yet), Write mode (Replace all rows, Add rows, Merge on a key), Key, Make the model, Cancel; `?folder=` (`~` is the top) and `?reads=` | ME:688-868 | second agent, 2026-12-04 | holds |
| Path message, "is made as a draft.", "is a new pipeline: this is its first model." | ME:721,741,862-866 | second agent, 2026-12-04 | holds |
| New model without `resource:write`, or in production, is disabled with the notice | ME:760-770 | second agent, 2026-12-04 | holds |
| Header: Draft marks (Draft, never deployed / Draft / Removing), ownership tag, presence, Undo and Redo, Rename, Discard draft / Remove / Keep this model, Save with the save shortcut; "Managed in the repository: the model is removed there." for a model kept in the repository | ME:395-448; `kit/status.tsx:294-305`; `kit/RemoveDraftButton.tsx:18-80` | second agent, 2026-12-04 | holds |
| Remove's extra sentence "Its derived table and its rows stay, as every table's do." | ME:424 | second agent, 2026-12-04 | holds |
| Rename opens "Name and path of *path*" with Path and Title | `screens/ResourceIdentity.tsx:178,352-363` | second agent, 2026-12-04 | holds |
| Save has no autosave; disabled when the model has a draft and nothing changed since it was saved (enabled for a deployed model with no draft); toast "*path* is saved as a draft. It is checked again when it is deployed." with Review and deploy; leave guard "Your changes to *path* are not saved." | ME:146-152,253,436-445 (`disabled={!keep.dirty && draft !== undefined}` at 444) | second agent, 2026-12-04 | corrected: the page said "disabled until something changed"; it now says when there is a draft |
| Show: SQL / Source; Source shows `platform/<name>` read only; `?view=source` | ME:296-318,497-531 | second agent, 2026-12-04 | holds |
| The check runs 400 ms after the last key; "Checking…", "Passes the checks a deploy runs.", "N problem(s) a deploy would refuse.", "The checks could not run:" | ME:80,265-285,598-620 | second agent, 2026-12-04 | holds |
| Problems: "Line N, column M" button and "Use *name*" buttons | ME:622-670 | second agent, 2026-12-04 | holds |
| Preview: Rows to preview (starts at 100, from 1 to the most the check says, 1,000), Preview, "Running for … and stops at N seconds.", the answer's parts, key repeats, "reads as you do" | MP:97-98,125-239; MC:17 (`most: 1000`, `default: 100`) | second agent, 2026-12-04 | holds |
| Preview needs `sql:read`; without it the button is disabled and the notice says so | MP:167-181; MC:181-185 | second agent, 2026-12-04 | holds |
| Panel parts and their order: Status, Reads, Read by, How it writes, What starts it, Freshness, Tests, Columns, Who sees its rows, About | MS:277-715 | second agent, 2026-12-04 | holds |
| Status: not deployed shows Never built and "A run runs what is deployed, so it can run once this model is deployed."; error, Last run, Next run, Run from the graph… (from 768 px, disabled without `model_run:write`) | MS:847-964 | second agent, 2026-12-04 | holds |
| Last run is the time of day for today or the date otherwise, a link to `pipeline-runs/{id}`, which opens the run in Runs | `kit/format.ts:37-40`; `ListScreen.tsx:645`; `screens/Tenant.tsx:714-720` | second agent, 2026-12-04 | holds |
| Reads: chips link to a table or a model; unknown names are marked not found and show their line | MS:122-165,288-303 | second agent, 2026-12-04 | holds |
| Read by: the impact of the save, rebuilt from scratch for a replace model, what reads it, the changed-merge-key line | MS:307-343; `kit/pipelines.tsx:421-570` | second agent, 2026-12-04 | holds |
| How it writes: three modes, Key up to five columns | MS:344-380 | second agent, 2026-12-04 | holds |
| What starts it: When a table it reads changes, Quiet for (60 s), At most (600 s), in hours, minutes or seconds; Schedule N with Remove schedule N; Add a schedule up to 9 | MS:382-510 | second agent, 2026-12-04 | holds |
| Freshness: Say it is stale when it is old; Within in days, hours or minutes | MS:512-545 | second agent, 2026-12-04 | holds |
| Tests: Add a test up to 50; Test kinds Never empty, Unique, One of a list, Found in another table; Column(s), Values, Table, Its column; Remove test N | MS:547-588,58-63,720-860 | second agent, 2026-12-04 | holds |
| Columns: each column with its type and a note up to 500 characters; "Volvel adds id, created_at, updated_at to every row."; Shown as; Index | MS:590-682 | second agent, 2026-12-04 | holds |
| Who sees its rows: the three row policies; About: What it is for, 500 characters | MS:684-715 | second agent, 2026-12-04 | holds |
| The panel is beside the SQL from 1024 px (`lg:`) and under it below | ME:489 | second agent, 2026-12-04 | holds |
| States: no model at the path, kept in the repository (Take it over, the taking-over notice), in code, removed in a draft, production, read only, draft clash, assistant proposal, no `sql:read` | ME:376-387,452-496,500-503; `kit/ownership.ts:29-37` | second agent, 2026-12-04 | holds |
| Open a model and the checks need `resource:read` | MC:79-103 | second agent, 2026-12-04 | holds |
| Save, Rename, Remove, Take it over, Make the model need `resource:write` (`maySave`) in a dev workspace | `apps/control-plane/src/routes/queries.ts:316`; ME:166-169,760 | second agent, 2026-12-04 | holds |
| Status needs `model_run:read`; Run from the graph needs `model_run:write` | `apps/control-plane/src/routes/pipelines.ts:520-523`; MS:944-960 | second agent, 2026-12-04 | holds |
| The picture `console/pipelines-model-editor` is `revenue/daily_by_clinic` in Sandbox | `packages/docs/shots/pipelines.mjs` | second agent, 2026-12-04 | holds |
| The Read by part of a deployed model with no draft says "Once deployed, this draft changes 1 table." (not documented on the page) | MS:307-343 (`action="save"`); `kit/pipelines.tsx:366-372,429` | second agent, 2026-12-04 | confirmed in the code (`LEAD.save` is used whatever the draft state); reported as wording to fix |
| The save shortcut and the preview shortcut: Mod+Enter in the SQL runs the preview with `limit: 100`, not the **Rows to preview** number, which only the **Preview** button uses | ME:362-369 (`runPreview`); MP:101-107 (`go`) | second agent, 2026-12-04 | corrected: the page now says the shortcut previews 100 rows; reported as a likely bug |
| "Rows to preview" error "Must be a whole number from 1 to 1,000.", the answer's lines ("Its table's columns", "And id, created_at, updated_at, which Volvel adds. The deploy sets each column's type from the SQL.", "N rows", ", and there are more") | MP:95-99,192-194; `pipelines/model.ts:53` | second agent, 2026-12-04 | holds |
| Source view path is `platform/<path>.model.yaml`: the `platform/` is the editor's own text, the file name is `<path>.model.yaml` | ME:524-535; `packages/manifest/src/files.ts:297-299` | second agent, 2026-12-04 | holds |
| "Keep this model" is the button `Keep this ${noun}` and "Managed in the repository: the model is removed there." is the text for a model kept in the repository, both from the shared remove button | `kit/RemoveDraftButton.tsx:18-30,72-78` | second agent, 2026-12-04 | holds |
| Rename is shown for `maySave && !kept`; Undo and Redo not shown when read only; Take it over shown for `kept && maySave` | ME:200,408-416,452-460 | second agent, 2026-12-04 | holds |
| Notices: "This model lives in the repository…" (code), the production notice, the `resource:write` notice, "This model is removed in your drafts…", the taking-over notice | ME:456-490; `kit/ownership.ts:29-37` | second agent, 2026-12-04 | holds |
| Test, Column(s), Values ("Separated by commas"), Table, Its column; Remove test N; Remove schedule N; Schedule N; Quiet for / At most in hours, minutes or seconds; Within in days, hours or minutes; at most 50 tests, 5 key columns, 10 triggers in the manifest (the console offers 9 schedules besides the inputs trigger) | MS:58-63,70-76,432-545,720-860; `packages/manifest/src/kinds.ts:1690-1900` | second agent, 2026-12-04 | holds |
| Who sees its rows options Everyone with access sees every row / Each person sees their own rows / Rules decide | `screens/RowRules.tsx:289-295` | second agent, 2026-12-04 | holds |
| Run from the graph… opens the graph in its list view on this model, from 768 px wide (`WIDE.rail`) | MS:944-960; `kit/layout.tsx:40` | second agent, 2026-12-04 | holds |
| Ctrl+Enter (:kbd[⌘↵]) previews as many rows as **Rows to preview** says, as the Preview button does, and runs nothing while the field says what is wrong | apps/console/src/screens/ModelEditor.tsx:369-370; apps/console/src/pipelines/ModelPreview.tsx:46-54,109 | writer, from the code | holds |
| **Read by** for a deployed model with no draft begins "Each run of this model writes N tables"; with a draft, "Once deployed, this draft changes" | apps/console/src/kit/pipelines.tsx:403-408,465 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The editor's run key previews as many rows as **Rows to preview** says, and runs nothing while that field is wrong; Read by begins "Each run of this model writes" for a deployed model with no draft | apps/console/src/screens/ModelEditor.tsx:367-377; apps/console/src/pipelines/ModelPreview.tsx:49-54; apps/console/src/pipelines/ModelSettings.tsx:312; apps/console/src/kit/pipelines.tsx:407 | second agent, from the code, 2026-12-04 | holds |

## The workbench shell (#679), 2026-12-10

The page was rewritten for the model editor's shell: the header, the description in place, the thin read-only bar, **SQL** and **File**, the tabs under the SQL and the rail. Lines are current on branch `feat/679-model-editor-shell`, from `25300471`. ME = `screens/ModelEditor.tsx`, MR = `pipelines/ModelRail.tsx`, MRun = `pipelines/ModelRun.tsx`, MEd = `pipelines/ModelEditors.tsx`, ROB = `kit/ReadOnlyBar.tsx`. Checked by the writer against the code and in a browser walk of a Fernhill seed at `http://localhost:8679`, as Maya Brooks, at 1440, 768 and 390 px, light and dark, on `revenue/daily_by_clinic` (taken over, then edited), `vetbase/daily_visits`, `vetbase/visits` and `supplies/vetsupply_orders`, and by `e2e/model-editor.spec.ts` run against it.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The editor fills the window and the section's list folds away; F1 opens `build-pipelines` | `nav.ts:341,371` | writer, walk | holds |
| Header: pipeline link and name, status once its runs are read, the pencil for Name and path, the draft badge (Draft, never deployed / Draft · N changes / Removing / Saving… / Not saved with Retry / In the console or In the repository), presence, Undo and Redo, Backfill…, Run ▾, Deploy draft, ⋯ | ME:~800-960 | writer, walk | holds |
| No Save: a change is saved a moment after the last (1200 ms); a failed save is tried again, waiting longer, and given up after five; ⌘S saves at once with "*path* is saved as a draft." | ME:393-425 | writer; unit tests; failed-save walk (PUT answered 500) | holds |
| The description in place: Enter keeps, Shift+Enter a new line, Esc puts back; "Say what this table holds" when empty; plain when read only | `kit/InPlaceText.tsx:10-110`; ME `<InPlaceText` | writer, walk | holds |
| The thin bar's words, with and without Take over…, and the three lines of the confirm for a model kept in the repository | ROB:52-56,58-98,100-128,134-175 | writer, walk (the confirm read in the browser) | holds |
| "Refused", not "skipped": a repository deploy after a console change is refused (409 `console_changed`) | `apps/control-plane/src/deploy.ts` | writer | holds; the board's "skip" was not true, so the line says refused |
| SQL / File (Code and Extract name the first tab); File shows `platform/<path>.model.yaml` read only; a code model's two files; `?view=file` (and the old `?view=source` opens File) | ME:205,581,1017-1022; `pipelines/modelSource.ts` (`modelFiles`) | writer, walk | holds |
| Check line: "Checks pass", "N problems", with the long words as its tooltip | ME `CheckLine` | writer, unit tests | holds |
| Tabs under the SQL: Preview (rows and ms on the tab), Columns (count), Tests (count, "N pass"), Access (count of rules); Limit; the tab is kept | ME:1418-1480; `kit/SqlWorkbench.tsx` (`RowsTabs`, `useWorkbenchMemory`) | writer, walk | holds |
| The preview's note "Rows you aren't allowed to see are left out of the preview; a run reads every row. A preview stops after N seconds." | `pipelines/ModelPreview.tsx` (`PREVIEW_LEFT_OUT`, `previewNote`) | writer, walk | holds |
| Rail parts and their order: status, Draft, How it updates, When it runs, Lineage, Columns, Tests, Who sees its rows; pencils say Change or See; the sheet's footer names the keys it writes | MR:85-950; MEd:16-110 | writer, walk | holds |
| The day strip shows this month in UTC; a window that starts before this month is said in words | MR:420-510 | writer, walk (`vetbase/daily_visits`, whose newest day is in 2023) | holds |
| When it runs: a schedule in words with its zone ("Pacific"), its next three runs from `POST models/next-runs`, paused by what, Stale after, the alert setting or "No alert: set the workspace's alerts" | MR:582-700; ME (`next-runs`, `alert-settings`) | writer, walk | holds |
| Run ▾: Run it, Run what it reads then it, Run it and what reads it; the plan from `POST models/run` with `check: true`; "A run runs what is deployed. Your draft runs once it is deployed."; disabled with why | MRun:29-185 | writer, walk (menu opened) | holds |
| Deploy draft asks "Deploy *path*?" and deploys this path alone | MRun:191-215 | writer | holds |
| The rail is a column from 1280 px (`WIDE.inspector`), a Settings tab below it; on a phone Backfill and Deploy draft leave the header | ME:678-679,1468; `kit/layout.tsx:40` | writer, walk at 768 and 390 | holds |
| Permissions: Run and Backfill need `model_run:write` | MRun:~110-125; ME `useMay` | writer | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The editor's **Run ▾** has **Run this model**, **Run what it reads, then it** and **Run it and what reads it**; no full refresh there | `screens/ModelEditor.tsx:1006-1013`; `pipelines/ModelRun.tsx:29-33,88-92` | writer (#686), 2026-12-10 | holds (corrected from "Run it") |
| The rail runs in the order Status, Draft, How it updates, When it runs, Lineage, Columns, Tests, Who sees its rows | `pipelines/ModelRail.tsx:217,382,559,716,882,958,1016,1068` | writer (#686), 2026-12-10 | holds; walked (revenue/daily_by_clinic) |
| A model that reads another says "After vetbase/visits" and "And whenever someone presses Run." | walked, `/pipelines/edit/vetbase/daily_visits` | writer (#686), 2026-12-10 | holds; walked |
| Next runs say "Next:", or "Once resumed:" while it is paused | `pipelines/WhenItRuns.tsx:393` | writer (#686), 2026-12-10 | holds; walked |
| The How it updates popover: five options and their sentences; **Store by**: Nothing, Day, Week, Month; "Pick Rewrite recent days or a By column first."; footer "Writes writeMode · mergeKey · history · incremental · partition · keep" | walked; `pipelines/ModelEditors.tsx:31-39` | writer (#686), 2026-12-10 | holds; walked |
| The When it runs popover: **Schedules**, **Also run when … change**, **If it falls behind**, footer "Writes triggers · freshness" | walked; `pipelines/ModelEditors.tsx:40-44` | writer (#686), 2026-12-10 | holds; walked |
| Columns, Tests, Access tabs with counts and footers "Writes columns · display · indexes · tests", "Writes tests", "Writes rules" | walked; `pipelines/ModelColumns.tsx:37`; `pipelines/ModelEditors.tsx:45-46` | writer (#686), 2026-12-10 | holds; walked |
| Test kinds are **Not empty**, **Unique**, **One of**, **Points to**, **SQL** | `pipelines/testWords.tsx:12-17` | writer (#686), 2026-12-10 | holds |
| Access cards **Anyone who can read data**, **Rules decide**, **Only the all-rows permission** | `screens/RowRules.tsx:793-833` | writer (#686), 2026-12-10 | holds |
| The thin bar says "Read-only. The repository owns this model; change it there, or take it over to change it here." with **Take over…** | `kit/ReadOnlyBar.tsx:54` | writer (#686), 2026-12-10 | holds; walked |
| **SQL** and **File** tabs; **Show** is the control's label | `screens/ModelEditor.tsx:1092-1097` | writer (#686), 2026-12-10 | holds |
| **Backfill…** is in the header for a deployed model that reads only new rows, and opens one sheet, **Backfill *path***, "Runs the model again over months you pick, oldest first." | `pipelines/ModelBackfill.tsx:94-106`; `pipelines/Backfill.tsx:489-493` | writer (#686), 2026-12-10 | holds; walked |
| Months: a row of months per year, all years in one grid; weeks: a year with Previous/Next; days: a month with Previous/Next | `pipelines/Backfill.tsx:436-480` | writer (#686), 2026-12-10 | holds; walked (months) |
| Quick picks: This month, Last 3 months, Every month with rows; This week, Last 4 weeks, Every week with rows; Today, Last 7 days, Every day with rows | `pipelines/backfillPicks.ts:289-302` | writer (#686), 2026-12-10 | holds; walked (months) |
| Legend: Has rows, No rows, Picked, Last backfill, Older than it keeps (n) | walked; `pipelines/Backfill.tsx:633-650` | writer (#686), 2026-12-10 | holds; walked |
| The sentence "It's stored by month, so you pick whole months; click or drag. Months are in UTC."; **Each run reads** A day / A week / A month for a model not stored | `pipelines/Backfill.tsx:477-486,548-560` | writer (#686), 2026-12-10 | holds; walked |
| **Rebuild what reads it, after**, "· nothing reads it"; **What it will do**, "Pick the months to rebuild."; "Backfill 1 of 2" | `pipelines/Backfill.tsx:595-601,1063,1088` | writer (#686), 2026-12-10 | holds; walked |
| Foot: "Last backfill: May 2023, 53 rows", **Cancel**, **Backfill** or **Backfill 3 months**; "Started a backfill of *path*, 3 months."; "No rows yet: run it first, or pick what to fill." | `pipelines/Backfill.tsx:317,344,385-394,569` | writer (#686), 2026-12-10 | holds; walked (foot, Cancel, Backfill) |
| The page's pipeline links go to `pipeline-page` and `lineage` | `packages/docs/content/console/reference/screens/build/model-editor.md` | writer (#686), 2026-12-10 | holds |
| The screenshot `console/backfill-months` replaces `console/backfill-sheet` | `packages/docs/shots/pipelines.mjs` | writer (#686), 2026-12-10 | to check when the lead's shots are in |
