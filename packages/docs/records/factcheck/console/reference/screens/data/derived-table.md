# Fact-check record: console/reference/screens/data/derived-table

Lines are current at commit `6c27126c` (branch feat/410-pipelines-docs-fernhill-e2e), 2026-12-04. Paths are under `apps/console/src`. DT = `pipelines/DerivedTable.tsx`, DA = `screens/Data.tsx`, KP = `kit/pipelines.tsx`. Written by the page's writer; checked by a second agent on 2026-12-04, against the code at this commit. The walk: `revenue/clinic_summary` in Sandbox of a Fernhill seed at `http://localhost:8410`, as Maya Brooks, 1440 and 390 px: Rows, Schema, History and Tests, and a row opened.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A derived table is a table with `builtBy`; its page is the table's page with the Derived tag; the list marks it | DA:1787-1791,2095,2129; KP:196-202 | second agent, 2026-12-04 | holds |
| The Derived tag is fixed when the table is made | KP:192-196 | second agent, 2026-12-04 | holds |
| New model reading this opens the editor with `?reads=`, on every table not retired, for someone with `resource:write` (#500) | `apps/console/src/screens/Data.tsx:2056-2058,2133` | writer (#500), 2026-12-04 | holds |
| Description line: description, rows, who sees rows, "Managed as files." | DA:2138-2142 | second agent, 2026-12-04 | holds |
| Facts: Status (pill with sentence), Rows last changed ("Not since it was made"), Built by (link and ownership tag), Read by (counted by kind; the first three; "and N more"; "Nothing deployed uses it") | DT:128-185; `kit/references.tsx:64-77` | second agent, 2026-12-04 | holds |
| On a phone only Status and Built by show | DT:141-170 (`hidden sm:contents`) | second agent, 2026-12-04 | holds |
| Tabs Rows, Schema (in place of Definition), History, Tests; the `?view=` values | DA:2096,2111-2121 | second agent, 2026-12-04 | holds |
| Rows: no Add row, no checkboxes, no edit, no Delete row; the sentence "Built by *model*. Change the model, not the rows."; no Keys popover; the row inspector only shows the row | DA:2215-2229,384-386,489-497; KP:204-206 | second agent, 2026-12-04 | holds |
| Schema: the note linking the model; Columns, What reads it, What stands for a row, Indexes, Who sees rows with See it as, Where it is stored; no Add column, Rename or Describe; the Retired columns text | DA:2972-2981,3327-3335,3396-3420 | second agent, 2026-12-04 | holds |
| History: write-mode sentence, "Each run of the model writes its rows in one step…", the newest 20 runs, columns Run, Started, Rows written, Tests, Took; Tests and Took drop on a narrow window (priority 2 and 3) | DT:196-284; `apps/control-plane/src/kernel/data/derived-facts.ts:54` | second agent, 2026-12-04 | holds |
| Started words: By hand, By hand, from the console / CLI / API / assistant, On its schedule, Its inputs changed, A retry | DT:104-124 | second agent, 2026-12-04 | holds |
| Rows written words: "N new, N changed, N removed", "No row changed", "Nothing written" | DT:127-136 | second agent, 2026-12-04 | holds |
| Under the list: the run log link to Runs | DT:262-271 | second agent, 2026-12-04 | holds |
| Tests: intro, test sentences, Passed / Failed with the failing count / Not run yet, a sample of failing rows with up to six columns, the last run that ran its tests | DT:287-390 | second agent, 2026-12-04 | holds |
| Never built state and its History text; the No tests state with Add a test to the model | DT:223-232,321-336 | second agent, 2026-12-04 | holds |
| A retired derived table has no tabs and no Bring back | DA:2095,2180-2200 | second agent, 2026-12-04 | holds |
| `table:read` for the page and its model facts | `apps/control-plane/src/routes/data.ts:520-524` | second agent, 2026-12-04 | holds |
| `data:read` for rows; changes are refused with "Built by *model*. Change the model, not the rows." | `apps/control-plane/src/routes/data.ts:620-628`; KP:204-206 | second agent, 2026-12-04 | holds |
| The picture `console/derived-table` is `revenue/clinic_summary` | `packages/docs/shots/pipelines.mjs` | second agent, 2026-12-04 | holds |
| History's write-mode sentence is given neither the last run nor `ran`, so it ends "Not run yet." even when runs are listed (the page quotes only "Replaces all rows.", "Adds rows.", "Merges on *key*.") | DT:196-212; `kit/pipelines.tsx:264-295` | second agent, 2026-12-04 | confirmed in the code; reported as a bug (the page is not wrong) |
| A run with no recorded trigger reads "From the CLI" and similar; the page lists the words for runs that have a trigger | DT:94-125 | second agent, 2026-12-04 | holds (not documented, rare) |
| Facts and tabs only for a table not retired: `derived = builtBy && !retired`; a retired derived table gets the Definition tab label and no facts | DA:2095-2120,2147,2178-2199 | second agent, 2026-12-04 | holds |

## History links to the run page (551a5f90)

Lines are current at commit `551a5f90`, 2026-12-04. Paths are under the repository root.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| In **History**, the time under **Started** links to `pipeline-runs/<pipeline run id>/models/<model run id>` when the run belongs to a pipeline run | apps/console/src/pipelines/DerivedTable.tsx:270-285 | writer, from the code | holds |
| History's first sentence gives the write mode and the counts of the last run that ended ("Last run: ..."), "Not run yet." only when no run has ended, and nothing when the model's runs are not known | apps/console/src/pipelines/DerivedTable.tsx:242-250; apps/console/src/kit/pipelines.tsx:269-300 | writer, from the code | holds |
| The header's description line is the description, the row count and who sees rows, with no "Managed as files" for a derived table; where the model is kept is the facts' In the console or In the repository | apps/console/src/screens/Data.tsx:2142-2146; apps/console/src/pipelines/DerivedTable.tsx:192; apps/console/src/kit/ownership.ts:13-15 | writer, from the code | holds |

## Second check of the 0.10.0 edits (becf9530)

Lines are current at commit `becf9530`, 2026-12-04. Paths are under the repository root. Checked against the code by an independent agent, from the code alone (no browser). A row marked corrected names the page's old words.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The History line reads "Last run: 1,204 rows.", "Last run: 32 new, 118 changed.", "Last run: 40 added." or "Not run yet."; a model whose runs are not known says nothing of them; the Started time links to the run on the pipeline run page, on this model's run; the description line leaves ownership to the facts | apps/console/src/kit/pipelines.tsx:268-309; apps/console/src/pipelines/DerivedTable.tsx:236-247,288-300; apps/console/src/screens/Data.tsx:2143-2148 | second agent, from the code, 2026-12-04 | holds |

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

## A rule in SQL (#629)

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The No tests state's words, with "or hold the rows to a rule written in SQL" | `apps/console/src/pipelines/DerivedTable.tsx:505-507` | writer, 2026-12-07 | holds |
| A rule in SQL on the Tests tab: its name, what it means, **The rule's SQL**; "The first *N* of the *M* rows its SELECT gave."; 20 rows at most, in the SELECT's columns' order, up to eight; a list on a phone | `apps/console/src/pipelines/DerivedTable.tsx:540-660`; `packages/manifest/src/kinds.ts:1707`; walk at 1440, 768 and 390 | writer, 2026-12-07 | holds |

## Edits for #686

Lines are current at commit `7be4f4d5` plus the working tree of the #686 docs pass, 2026-12-10. Paths are under `apps/console/src` unless they start `packages/` or `apps/`. Checked against the code by the writer, and against the walk instance (Fernhill's sandbox, http://localhost:8686, 1440 px, light) where the claim says walked. A second agent has not yet checked this section.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| **Backfill…** and a Partitions cell's **Backfill it…** / **Backfill these N…** open the one backfill grid, described on the model editor page; the link is `model-editor#backfill` | `pipelines/PartitionGrid.tsx:694`; `pipelines/Backfill.tsx:489-493` | writer (#686), 2026-12-10 | holds |
| The pipeline link goes to `pipeline-page` | `packages/docs/content/console/reference/screens/data/derived-table.md` | writer (#686), 2026-12-10 | holds |
