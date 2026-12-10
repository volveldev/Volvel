# Run log: console/how-to/pipelines/take-over-a-repository-model (0.12.2)

- Instance `http://localhost:8686`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `59ff3e24` (branch build/686-pipelines-docs) plus its uncommitted changes, 2026-12-10. Playwright, Chromium, 1440 x 900, light. Signed in as Maya Brooks (tenant admin) in Fernhill Sandbox (dev workspace).
- The walk used a pipeline `docswalk` where a page says `revenue` and a model of its own, because `revenue` holds Fernhill's models, which other work reads. The models were `docswalk/paid_by_clinic`, `docswalk/daily_by_clinic` and a draft `docswalk/visits_by_clinic`. At the end the pipeline was removed with **Remove…** and the removal deployed, choosing only its models' drafts (two retired tables, 142 rows, are kept as the review says). Nothing in `revenue/*`, `vetbase/*`, `supplies/*` or `practice/*` was changed or deployed.

## Seen

1. **Build > Pipelines**: `revenue` says **REPOSITORY** under **Lives in**. The row's arrow ("Show the models of revenue") listed its models with **Edit**; pressing the pipeline's name opened its page instead (`pipelines/p/revenue`), where the bar said "Read-only. The repository owns this pipeline; change it there, or take it over to change it here." with **Take over…** (not pressed), and the card of a model had **Open model**.
2. **Edit** beside `revenue/clinic_summary`: `pipelines/edit/revenue/clinic_summary`, read only, with the bar "Read-only. The repository owns this model; change it there, or take it over to change it here." and **Take over…**.
3. **Take over…** by keyboard (focus, Enter): "Take over revenue/clinic_summary?" with the three lines; **Take over**: the bar was gone.
4. The description clicked, " (docs walk)" typed, Enter: the badge went through **Saving…** to **Draft · 1 change**.
5. **Deploy draft**: "Deploy revenue/clinic_summary?" "It changes its description. It becomes a version of this workspace, alone: your other drafts stay drafts. Its next run runs it." **Cancel** was pressed: nothing was deployed.
6. ⋯ > **Discard draft**: "Discard this draft?" "The model goes back to how it was last deployed. One that was never deployed is gone." **Discard**: the bar returned.
7. The earlier take-over of `revenue/daily_by_clinic` (also discarded) showed the same confirm and bar.

## What the page got wrong

- The old page started from "the `revenue` row" of the old panel, with **Kept** and **Its models**. Those are gone. It now starts from the arrow of the list's row (or **Open**, the card and **Open model**).
- It said **Save**: there is none (autosave).
- It said the bar belongs to a model; the pipeline's page has its own bar whose **Take over…** takes only `pipeline.yaml`. Added.

## Not run

- **Deploy** of the take-over, and **Review and deploy** with the model **CHANGED** ("No change that matters to how it runs."): deploying a take-over of a Fernhill model would move it to the console in the shared sandbox; the claims are from the 0.10 log and `CP/model-kept.test.ts:150-163`.
- `volvel pull` and `--force`: the CLI was not run.
- A model defined in code and a production workspace; the pipeline's **Take over…** confirm.
