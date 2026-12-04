# Run log: console/how-to/pipelines/write-a-model-in-the-console (0.10)

- Instance `http://localhost:8410`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `6c27126c` plus the branch's uncommitted Fernhill `revenue` pipeline, 2026-12-04. Playwright, Chromium, 1440 x 900, light.
- Devi Shah (developer), Fernhill Sandbox (dev workspace).
- The walk used the folder `docs_walk` where the page says `revenue` (a new folder, typed after **A new folder…**), because `revenue` holds Fernhill's two models, which another test reads. The model was `docs_walk/paid_by_clinic`. Everything else is as the page says.

## Seen

1. **Build › Pipelines**: the list has one pipeline, `revenue`, "2 models", **Paused** "1 of 2", **IN THE REPOSITORY**. **New model** opens `pipelines/new`.
2. **New model**: **Pipeline** (None: at the top, revenue, A new folder…), **Name**, **Reads** (the workspace's tables and the two models' tables), **Write mode** (Replace all rows, Add rows, Merge on a key). After **A new folder…** a **Folder** field appears; after a name the page says "Its path, and its derived table's, is docs_walk/paid_by_clinic." and "docs_walk is a new pipeline: this is its first model." With **Merge on a key**, **Key** lists `invoices`' columns.
3. **Make the model**: the message "docs_walk/paid_by_clinic is made as a draft."; the editor opens on `pipelines/edit/docs_walk/paid_by_clinic`, header "Draft, never deployed", **IN THE CONSOLE**, **Rename**, **Discard draft**, **Save**; "Passes the checks a deploy runs."; SQL `select number, appointment, ... from invoices`; **STATUS** "Never built"; **READS** `invoices`.
4. The SQL replaced with the page's `SELECT`: the line says "1 problem a deploy would refuse." and the settings say names `number`, which the SELECT does not give, and that it gives `clinic`, `paid_invoices`, `paid_cents`. **READS** now lists `invoices`, `clinics`.
5. **Preview**: "Its table's columns" clinic text, paid_invoices number, paid_cents number, "And id, created_at, updated_at, which Volvel adds."; "3 rows · 98 ms · read clinics, invoices"; northside 848 / 11179000, riverside 783 / 9835800, hilltop 606 / 7978800.
6. **Key**: `number` removed, the editor says "A merge needs a key: the columns that say which row a row of the SELECT is, as `mergeKey: [day, region]`."; `clinic` chosen from the list: "Merges on clinic."
7. **Add a test**: a test "No row leaves clinic empty." with **Test** (Never empty, Unique, One of a list, Found in another table); **Unique** with **Columns** gives "No two rows have the same paid_invoices." for the first column, then the column is chosen.
8. **Save**: "docs_walk/paid_by_clinic is saved as a draft. It is checked again when it is deployed." and **Review and deploy**; "Passes the checks a deploy runs."
9. **Operate › Deploy** (`release`): the draft is listed under MODELS as NEW, with other drafts (Maya's app, other tests' models); one of those drafts was invalid, and the panel said "These changes cannot be deployed yet." until only the model's draft was ticked. With it ticked: "Deploying creates 1, changes 0 and removes 0. Table docs_walk/paid_by_clinic created." and **Check before deploying** with two warnings (rows open to everyone with `data:read` while `invoices` and `clinics` have row rules: "Give it row rules as strict as those of `invoices`."), then "A new derived table: it merges rows at each run on clinic, and is empty until its first run." and "Column paid_cents is numeric in the SQL and kept as a number, which holds about 15 significant digits. ..."
10. **Deploy the 1 chosen**: the screen listed version v4 under VERSIONS OF Sandbox. `/models/status` listed the model with no run.

## What the page got wrong

- The first draft said the preview is "refused" without `sql:read`; the editor grays out **Preview** and says so (`ModelPreview.tsx`). Corrected.
- The run did not use `revenue` for the folder (see above); the choice of an existing folder is the same control as the new one and was not separately run.

## Not run

- Row rules (**Who sees its rows**): the page only names the setting.
- The write in **Add rows** and **Replace all rows** from this page: the model was deployed as a merge and its first run is in the next guide's log.
- The model was left deployed in `docs_walk` of the sandbox, with the other `docs_walk` models of these logs. Nothing in `revenue/*` was changed.
