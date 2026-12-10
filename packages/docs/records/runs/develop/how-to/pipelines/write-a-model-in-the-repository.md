# Run log: develop/how-to/pipelines/write-a-model-in-the-repository.md

- Instance: http://localhost:8410, the walk instance of issue #410, commit `6c27126c` with the working tree of the docs lane (2026-12-04). CLI `volvel 0.9.1`, built from the worktree (`packages/cli/dist/bin.js`), Node v24.15.0, Linux. Terminal only: no browser width, theme or keyboard walk applies, and the console steps (**Data** › **Tables**, **Derived**, **Take it over**) were read from the code, not walked.
- Not Fernhill's workspaces. A deploy deletes what the repository lacks, so the page's commands, written for `--tenant fernhill --workspace sandbox`, were run as `--tenant docs-models --workspace dev`: a tenant made for this run by the operator admin (`POST /tenants` with `addCreator`), one dev workspace `dev` (triggers running), and signed in with an API key made for the run (`docs-models-run`, profile `docs-models`). Only the slugs differ from the page; the output lines the page shows say `sandbox (dev)` where the run said `dev (dev)`.
- The repository: `volvel init` made it, then the starter's script moved to `src/index.ts` (the default entry; `volvel.yaml` removed), the starter's two resource files removed, and `@volvel/sdk` linked from `packages/sdk`. Console folder `platform/`. Two tables of its own, simplified from Fernhill's: `platform/clinics.table.yaml` (`code`, `name`) and `platform/invoices.table.yaml` (`number`, `clinic` reference, `total` integer, `status` enum unpaid/paid/void, `issued_on` date). Deployed first (version 1), then seeded through the rows API: 3 clinics (northside, riverside, hilltop) and 19 invoices over 1, 2 and 3 December 2026 (one void).
- The two model files are copies of `examples/fernhill/platform/revenue/daily_by_clinic.model.yaml` and `clinic_summary.model.yaml`, unchanged.

## The steps as followed

1. `volvel build` with `daily_by_clinic` only: listed `model      revenue/daily_by_clinic`, exit 0. Changing `from invoices i` to `from invoice i`: `The build failed:` and `platform/revenue/daily_by_clinic.model.yaml:10:12: There is no table "invoice" in this repository, and no model builds one. Did you mean "invoices"? ...`, exit 1. Put back.
2. Added `clinic_summary.model.yaml`; `volvel build` listed both models. Made `daily_by_clinic` read `"revenue/clinic_summary"`: both files refused with `Models may not read each other in a circle: ...` (the sentence on the page is the first), exit 1. Put back.
3. `volvel deploy --preview --tenant docs-models --workspace dev`: `Deploying would leave dev (dev) with: 2 created, 0 updated, 0 deleted, 3 unchanged.` and the review as the page shows it, ending `Nothing was changed. Run it again without --preview to deploy.` Then `volvel deploy`: `Deployed version 2 to dev (dev): 2 created, 0 updated, 0 deleted, 3 unchanged.`
4. `volvel run revenue/daily_by_clinic --downstream --tenant docs-models --workspace dev`:

   ```text
   Pipeline run 01a2429d-da50-7178-8a72-d48f838d1c22: 2 models: revenue/daily_by_clinic, revenue/clinic_summary.
   revenue/daily_by_clinic: succeeded. 9 inserted, 0 updated, 0 deleted.
   revenue/clinic_summary: succeeded. 3 inserted, 0 updated, 0 deleted.
   Succeeded.
   ```

   Exit 0. This is the first run of both, and the output the page shows.
5. Read the rows with `GET …/rows/revenue/clinic_summary`: northside 3 days, 9 invoices, 51,750 billed, 13,500 paid, last day 2026-12-03; riverside 6 and 30,750; hilltop 3 and 13,500. A `POST …/rows/revenue/clinic_summary` answered 409 `derived_table`, `Built by revenue/clinic_summary. Change the model, not the rows.`
6. Run `daily_by_clinic` again, nothing changed: `0 inserted, 0 updated, 0 deleted`. Added an invoice for a new day (`INV-2000`, 4 December) and ran: `1 inserted`. Changed an unpaid invoice to paid and ran: `1 updated`; `clinic_summary` replaced its rows (`3 inserted, 0 updated, 3 deleted`) each time a run reached it.
7. Removed `clinic_summary.model.yaml` and ran `deploy --preview`: refused with `This deploy would delete 1 resource made in the console, because this repository has no file for it: - revenue/clinic_summary` and the advice for `volvel pull` and `--allow-delete`. `volvel deploy --allow-delete revenue/clinic_summary`: `Deployed version 7 to dev (dev): 0 created, 0 updated, 1 deleted, 4 unchanged.`, `Table revenue/clinic_summary retired. Its rows are kept.` The file was put back and deployed: `Table revenue/clinic_summary brought back, with its rows.`
8. The code version: `defineModel` for `revenue/clinic_summary` exported from `src/index.ts`, the file moved aside. `volvel build` listed both models. `volvel deploy --preview` listed `updated model revenue/clinic_summary (changed)` with no change of body and the note `model revenue/clinic_summary is defined in code again: the console's take-over is undone.` (that was the move from a file to code, not a change to the model). With a trailing newline in the SQL, as a `|` block has, the body was the same. Not deployed; the file was put back and `deploy --preview` said `0 created, 0 updated, 0 deleted, 5 unchanged`.

## The page got wrong (and was corrected)

- A first draft said a model that reads another prints its line only when it ends, and nothing else; the follow loop also prints `<model>: running` when it sees one running (`model-run.ts:152-158`). The second page says so. In this run every run ended before the first look, so no `running` line was seen.
- A first draft said a deploy that lacks a model's file removes the model and its table with its rows; the deploy is refused until `--allow-delete`, and the table is retired with its rows kept. Corrected from step 7.
- A first draft started from `volvel init`'s `src/index.ts`; `volvel init` writes its entry to `scripts/hello.ts` and a `volvel.yaml`. The page does not depend on it; the repository-layout reference was corrected.

## Not run

- The console steps: **Data** › **Tables** and the **Derived** tag, **Operate** › **Runs**, **Take it over** and the read-only editor (read from `apps/console/src`).
- The deploy of the model in code (only previewed).
- A deploy refused by a model whose SELECT gives a type a column cannot hold (read from `derived.ts:68-77`).
- Fernhill's own `sandbox` workspace: the files are unchanged copies of Fernhill's, run against simpler tables of the same names.

## Walked again for #686, 2026-12-10

- The file block of `platform/revenue/daily_by_clinic.model.yaml` on the page was copied from `examples/fernhill/platform/revenue/daily_by_clinic.model.yaml` as it is now and compared with it. In a scratch repository with the two `revenue` models (and cut-down `invoices` and `clinics` tables), `volvel build` listed `model revenue/clinic_summary`, `model revenue/daily_by_clinic` and `pipeline   revenue`. Exit 0.

### Not run

- The deploy and run steps: not rerun. The page's output is from the earlier run; the file now has a second schedule and a test of its own, which a deploy and a run do not change in the lines the page shows.
