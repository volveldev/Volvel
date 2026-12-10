# Run log: develop/how-to/pipelines/describe-a-pipeline.md

- Instance: a throwaway one at http://localhost:8686, seeded by `examples/fernhill/setup/setup.mjs` on the branch `build/686-pipelines-docs` (on `7be4f4d5` plus the #686 docs pass). The CLI was the branch's `packages/cli/dist/bin.js`. 2026-12-10.
- The file steps were run in a scratch repository (`volvel build` only, nothing deployed): Fernhill's `invoices` and `clinics` tables cut down to the columns the models read, Fernhill's two `revenue` models and its `revenue/pipeline.yaml`, `src/index.ts` with `export {};`, and `@volvel/sdk` linked in.
- The console was read on Fernhill's sandbox as Maya Brooks at 1440 px, light, by a script that opened each screen and read its text.

## The steps as followed

1. Wrote `platform/revenue/pipeline.yaml` as the page shows it.
2. `volvel build`: the list of what was built had `table clinics`, `table invoices`, `model revenue/clinic_summary`, `model revenue/daily_by_clinic` and `pipeline   revenue`, and wrote the bundle. Exit 0.
3. Deploy: not run. See "Not run".
4. The sandbox, seeded with the same file: **Build** > **Pipelines** listed `revenue` with "Adds up each clinic's invoices by day, every hour and each weekday morning, then each clinic's days to date." under its name; lineage had the same sentence on the `revenue` lane; the pipeline's page (`pipelines/p/revenue`) had it under the title; its **Settings** tab had **Description**, the sentence, and "Writes pipeline.yaml · description". The pipeline said **Repository** and "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." with **Take over…**.

## The refusals, each run with `volvel build` in the scratch repository

- A `platform/lab/pipeline.yaml` with no model: `lab has a pipeline.yaml and no models. Add a model, or remove the file.`
- The same with its only model in `platform/lab/sub/`: the same line.
- `schedule: daily` beside `description`: `revenue (pipeline): /body must NOT have additional properties (schedule)`.
- A `description` of 501 characters: `revenue (pipeline): /body/description must NOT have more than 500 characters`.
- `platform/revenue.pipeline.yaml`: `platform/revenue.pipeline.yaml: a pipeline's file is platform/revenue/pipeline.yaml, in the folder of its models.`
- `platform/pipeline.yaml`: `platform/pipeline.yaml: a pipeline.yaml is kept in the folder of its models, as <folder>/pipeline.yaml. The models at the top are in no pipeline.`
- `platform/lab/pipeline.yaml` with a model in `platform/lab/` and Fernhill's `platform/lab.data_source.yaml` beside it: `platform/lab/pipeline.yaml: the path lab is already used by platform/lab.data_source.yaml.`

## Not run

- `volvel deploy --tenant fernhill --workspace sandbox` and the promotion: the walk had no API key for the instance, and a deploy of a scratch repository would have deleted what the seed made. What a deploy does with the file is read from `apps/control-plane/src/pipeline-file.test.ts` and from the seeded sandbox, which holds the file as a deploy leaves it.
- Taking the pipeline over and writing the sentence in the console (a draft of the file): not walked, to leave Fernhill's own pipelines as seeded. The sentence and the label were read from `pipelines/PipelinePage.tsx`.
- Dark theme, 768 and 390 px: not walked.
