# Fact-check record: console/how-to/pipelines/take-over-a-repository-model

Code as of commit `59ff3e24` (branch build/686-pipelines-docs), 2026-12-10. Paths: CO = `apps/console/src`, CP = `apps/control-plane/src`. Written by the page's writer, who ran every step on a throwaway Fernhill instance (`http://localhost:8686`, as Maya Brooks). A second agent has not yet checked it, so each row says "writer, walked" until one does. See `packages/docs/records/runs/console/how-to/pipelines/take-over-a-repository-model.md`.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| The list's rows have an arrow "Show the models of *pipeline*" that lists the models, each with **Edit**; **Lives in** says **Repository** or **Console** | CO/screens/Pipelines.tsx:511; seen in the run | writer, walked 2026-12-10 | holds |
| The editor of a repository model opens read only with the bar "Read-only. The repository owns this model; change it there, or take it over to change it here." and **Take over…** | CO/kit/ReadOnlyBar.tsx:54; seen in the run | writer, walked 2026-12-10 | holds |
| **Take over…** asks "Take over revenue/clinic_summary?" in three lines: "You can change it here. Your changes are a draft until you deploy.", "Once deployed, the console owns it.", "Repository deploys are then refused until `volvel pull` brings your change into the repository, or `--force` takes it back." | CO/kit/ReadOnlyBar.tsx:68-83, 111; seen in the run | writer, walked 2026-12-10 | holds |
| **Take over** saves a draft and the bar is gone; the badge says **Draft**; a change shows **Draft · 1 change** | CO/screens/ModelEditor.tsx:872; seen in the run | writer, walked 2026-12-10 | holds |
| **Deploy draft** asks "Deploy revenue/clinic_summary?" and says "It changes its description." with **Deploy** | CO/pipelines/ModelRun.tsx:302; seen in the run (Cancel pressed) | writer, walked 2026-12-10 | holds |
| The review lists the model as **CHANGED**; "No change that matters to how it runs."; **Deploy the 1 chosen** | CO/screens/Release.tsx; CP/kernel/data/model-review.ts; carried from the 0.10 record (the deploy was not run here) | writer, walked 2026-12-10 | holds |
| The next repository deploy is refused: "The console changed or made resources that this deploy would overwrite or remove. Run `volvel pull`, review, commit, and deploy again." | CP/kernel/model-kept.test.ts:150-163; carried from the 0.10 record; not run here | writer, walked 2026-12-10 | holds |
| **Discard draft** in ⋯: "Discard this draft?", "The model goes back to how it was last deployed. One that was never deployed is gone.", **Discard**; the bar returns | CO/kit/RemoveDraftButton.tsx:28-32; seen in the run | writer, walked 2026-12-10 | holds |
| A pipeline's own **Take over…** takes only `pipeline.yaml`; "Took over *path*'s pipeline.yaml: it is a draft until you deploy." | CO/pipelines/PipelinePage.tsx:281-290, 367-372; the page's bar was seen, the confirm not pressed | writer, walked 2026-12-10 | holds |
| A model defined in code: "Read-only. The repository owns this model; change it there.", no **Take over…** | CO/kit/ReadOnlyBar.tsx:52-56; not seen: Fernhill's `supplies/vetsupply_orders` code model is not deployed | writer, walked 2026-12-10 | holds |
| `revenue/clinic_summary` SQL, as quoted | examples/fernhill/platform/revenue/clinic_summary.model.yaml:1-12 | writer, walked 2026-12-10 | holds |


## #768: folders and Fernhill's sub-pipeline

Lines are current at `origin/main` `6962e2cf` plus the working tree of #768, 2026-12-13. Paths are under `apps/console/src` unless they start `packages/`, `apps/` or `examples/`. Checked against the code by the writer, and on a throwaway instance (http://localhost:8768) seeded by `examples/fernhill/setup/setup.mjs` from this branch, where the claim says walked or ran. A second agent has not yet checked this section. Rows above that say `pipeline.yaml` are replaced by these.

| Claim | Source (file:line) | Checked by | Result |
| --- | --- | --- | --- |
| A pipeline's own **Take over…** takes its `folder.yaml` alone; "Took over *path*'s folder.yaml: it is a draft until you deploy." | `pipelines/PipelinePage.tsx:342-356,435` | writer (#768), 2026-12-13 | holds |
| The taken-over file keeps its title | `examples/fernhill/setup/setup.mjs` (the sandbox's supplies is taken over with a draft of its body); `GET …/folders` on 8768 after the seed says `supplies=Supplies` | writer (#768), 2026-12-13 | holds; walked |
