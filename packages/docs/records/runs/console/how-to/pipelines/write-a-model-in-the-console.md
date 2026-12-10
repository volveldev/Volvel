# Run log: console/how-to/pipelines/write-a-model-in-the-console (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. **Build > Pipelines**: the list has 4 pipelines (practice, revenue, supplies, vetbase). **Model** (aria label "New model") opens the dialog **New model** over the list with the cards **SQL**, **Code**, **Copy a table**, the **Name** field, "Builds the table …/…. You start in the editor with select * from and the tables beside it.", **Pick a pipeline**, **Cancel** and **Create draft and open**.
2. **Pick a pipeline** lists practice, revenue, supplies, vetbase, **Not in a pipeline**, **New pipeline…**. After **New pipeline…** the dialog title became "New model in docswalk" and a **New pipeline** name field appeared; with no model name Enter said "Give it a name.". With `paid_by_clinic` it said "Builds the table docswalk/paid_by_clinic."
3. **Create draft and open**: the editor opened at `pipelines/edit/docswalk/paid_by_clinic`: header "Draft, never deployed", `Run`, `Deploy draft`, "Say what this table holds", **SQL | File**, "1 problem" (`select * from`, "Line 1, column 14 syntax error at end of input"), the Preview, Columns, Tests and Access tabs, and the rail ("Never built", "Deploy it, then run it to build its table.").
4. The page's SELECT typed into the SQL: the line said **Checks pass**; the rail's **Lineage** listed `invoices` and `clinics` as **Reads**; **How it updates** "Rebuilds the whole table."; **When it runs** "Only when someone presses Run"; **Columns** "3 columns, 0 described"; **Tests** "No tests"; **Who sees its rows** "Everyone who can read data sees every row."
5. **Preview**: "3 rows · 100 ms", "Read clinics, invoices.", northside 835 / 10993100, riverside 816 / 10717300, hilltop 569 / 7260000.
6. The description typed under the name and kept with Enter; **File** showed `platform/docswalk/paid_by_clinic.model.yaml` with `schemaVersion: 1`, `body.description`, `body.sql`.
7. **Deploy draft**: "Deploy docswalk/paid_by_clinic?" "It is made, and its table with it. It becomes a version of this workspace, alone: your other drafts stay drafts." **Deploy**: the draft badge went; the pipeline `docswalk` showed `docswalk/paid_by_clinic` with "Never built" until the first run. After **Run** > **Run this model** > **Run**: "Started a run of docswalk/paid_by_clinic." with **Open the run**.
8. The review (**Operate > Deploy**) was seen when removing the walk's pipeline: models under **MODELS** as **REMOVED**, "Deploying creates 0, changes 0 and removes 2." Each draft has a "Choose …" checkbox; other people's drafts (an app) were left unticked.

## What the page got wrong

- The earlier page told the reader to press **Save** and **Review and deploy** from a message. There is no **Save**: a change is saved to the draft on its own. Corrected, with **Deploy draft** and **Review**.
- It said the dialog opens with **SQL** chosen and a **Reads** list: the new dialog has the kind cards and no **Reads**. Rewritten.
- The check line says **Checks pass**, not "Passes the checks a deploy runs."

## Not run

- **Code** and **Copy a table** cards: only their descriptions were read. See the other pages for Copy a table.
- The dialog opened from a pipeline's page (**+ Model**) and from a table's page (**New model reading this**): the wording is from `model-editor.md`.
- A refused name ("is taken") and the `code:write` gray state: from `newModel.ts` and `NewModel.tsx`, not seen.
- Dark theme, 768 and 390 px.
- The Monaco editor was typed into with the clipboard-less `insertText`, which auto-indented each line; the page's SQL is what a person types.
