# Run log: develop/how-to/folders/describe-a-folder.md

Moved from `develop/how-to/pipelines/describe-a-pipeline` (#768). The earlier log, for `pipeline.yaml`, is in this file's git history.

- Instance: a throwaway one at http://localhost:8768, seeded by `examples/fernhill/setup/setup.mjs` on the branch `feat/768-fernhill-folders` (on `6962e2cf` plus #768), with VetSupply's MySQL and without Riverside's lab. The CLI was the branch's `packages/cli/dist/bin.js`. 2026-12-13.
- The file steps were run in a scratch repository (`volvel build` and `volvel upgrade` only, nothing deployed from it): Fernhill's five tables that the models read, its two `revenue` models, `src/index.ts` with `export {};`, and Fernhill's `node_modules`.
- The deploy was the seed's: it deployed Fernhill, with its 24 folder files, to the sandbox with `volvel deploy`, and promoted it to Clinics.
- The console was read as Maya Brooks by a script, at 1440, 768 and 390 px, light and dark.

## The steps as followed

1. Wrote `platform/revenue/folder.yaml` as the page shows it.
2. `volvel build`: the list had `model revenue/clinic_summary`, `model revenue/daily_by_clinic` and `folder     revenue/folder`, and wrote the bundle. Exit 0.
3. Deploy: the seed's `volvel deploy --tenant fernhill --workspace sandbox` said "Deployed version 1 to sandbox (dev): 133 created". `GET …/folders` then listed `revenue=Revenue (banknote)` and `revenue/forecast=Forecast (chart-column)`, in both workspaces.
4. **Build** › **Pipelines** listed `revenue` with its sentence under its name. Its page had the sentence under the title. The graph and the list showed the group **Forecast**, "revenue/forecast", "Sub-pipeline · 1 model". **Run** › **Run the pipeline** said "4 models with 1 sub-pipeline, revenue/daily_by_clinic first", and its window grouped the models under **Revenue** and **Forecast**. The run's page grouped them the same way.
5. Renamed the file to `pipeline.yaml`: `volvel build` warned "platform/revenue/pipeline.yaml is now platform/revenue/folder.yaml. Run volvel upgrade to rename it." `volvel upgrade --dry-run` said "1 pipeline.yaml file would be renamed to folder.yaml (nothing was changed):" and listed it. `volvel upgrade` said "Renamed 1 pipeline.yaml file to folder.yaml:" and listed it. `volvel build` then gave no warning.

## The refusals, each run with `volvel build` in the scratch repository

- `platform/lab/folder.yaml` alone: `lab has a folder.yaml and nothing in it. Add something to the folder, or remove the file.`
- `platform/folder.yaml`: `platform/folder.yaml: the top of a folder of resources is not a folder, so it has no folder.yaml. Keep it in the folder it names, as <folder>/folder.yaml.`
- `schedule: daily` in the body: `revenue/folder (folder): /body must NOT have additional properties (schedule)`.
- `icon: Bank Note`: `revenue/folder (folder): /body/icon must match pattern "^[a-z0-9][a-z0-9_-]*$"`.
- A `description` of 501 characters: `revenue/folder (folder): /body/description must NOT have more than 500 characters`.
- `platform/revenue.folder.yaml`: `platform/revenue.folder.yaml: a folder's file is platform/revenue/folder.yaml, in the folder it names.`
- A query at `platform/reports/folder.query.yaml`: `reports/folder (query): reports/folder is the path of a folder's file. Give the query another name.`
- Both `pipeline.yaml` and `folder.yaml`: `platform/revenue/pipeline.yaml: platform/revenue has a folder.yaml too. Keep folder.yaml, which replaces pipeline.yaml, and remove pipeline.yaml.`
- A name in `order` that is not in the folder was not refused. The page does not say it is.

## Not run

- Writing the sentence in the console on a pipeline the console keeps: not walked here. The label and the toast were read from `pipelines/PipelinePage.tsx`.
- Riverside's lab: not set up on this instance, so `lab/` was left out of the seed's deploy, as on a remote instance.
