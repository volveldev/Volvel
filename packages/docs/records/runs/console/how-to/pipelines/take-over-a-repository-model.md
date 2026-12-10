# Run log: console/how-to/pipelines/take-over-a-repository-model (0.10)

- Instance `http://localhost:8410`, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, on commit `6c27126c` plus the branch's uncommitted Fernhill `revenue` pipeline, 2026-12-04. Playwright, Chromium, 1440 x 900, light.
- Devi Shah (developer), Fernhill Sandbox. The model was `revenue/clinic_summary`, deployed to the sandbox from the repository by the seed.
- This log stops before the deploy of the taken-over draft. See "Not run".

## Seen

1. **Build › Pipelines**, the `revenue` row: the panel said **Paused** "Its schedule is paused: it runs only when started by hand. ...", "1 of 2 models", **Models** 2, **Kept** **IN THE REPOSITORY**, **Last cascade**, **Started by** "Schedule · every hour at :00", then **Its models**: `clinic_summary` **Fresh** with its description, `daily_by_clinic` **Paused**, and **Open the graph**, **New model here**.
2. `pipelines/edit/revenue/clinic_summary`: the header **IN THE REPOSITORY** and "Managed in the repository: the model is removed there." where **Remove** would be; the notice "This model was last deployed from the tenant's repository, and is changed there. Take it over to change it here: once its draft is deployed it is kept in the console. A deploy of the repository is then refused until volvel pull brings the change to the repository, or --force takes it back." with **Take it over**; the SQL and the preview as for any model, read only.
3. **Take it over**: the notice became "You are taking this model over from the repository: once its draft is deployed it is kept in the console. A deploy of the repository is then refused until volvel pull brings the change to the repository, or --force takes it back."; **Rename**, **Remove** and **Save** appeared; the SQL was editable.
4. **Save** with no other change: the header said **Draft** beside **IN THE REPOSITORY**, with **Rename**, **Discard draft**, **Save**, and the same notice.
5. **Operate › Deploy** with the draft chosen: under MODELS `revenue/clinic_summary` **CHANGED**, "No change that matters to how it runs."; "Deploying creates 0, changes 1 and removes 0."; **Deploy the 1 chosen**. The deploy was not pressed.
6. **Discard draft**: "Discard this draft?" "The model goes back to how it was last deployed. One that was never deployed is gone." **Discard**; the editor was read only again with **IN THE REPOSITORY** and the first notice. Nothing in `revenue/*` had changed.

## What the page got wrong

- Nothing was changed after the walk. The page's step 6 says a change that does not matter says "No change that matters to how it runs."; that is what the review said for a take-over with no edit.

## Not run

- **Deploy the 1 chosen** for the taken-over model, and **In the console** after it. Deploying it would have changed `revenue/clinic_summary` in the shared sandbox to be kept in the console, which another test reads, and a repository deploy to put it back deletes what the repository lacks in that workspace. The claims about the deploy and the refusal of the next repository deploy are from `apps/control-plane/src/model-kept.test.ts:150-163`.
- `volvel pull` and `--force`: the CLI was not run.
- A model defined in code, and a production workspace: their notices are from `ModelEditor.tsx` and were not seen.

## Walked again for #679, 2026-12-10

Steps 2 to 4 were walked on a throwaway Fernhill seed at `http://localhost:8679`, as Maya Brooks, at 1440 px, on `revenue/daily_by_clinic`: the thin bar over the SQL, **Take over…** reached by keyboard and pressed with Enter, its three lines read in the confirm, **Take over**, then the bar gone and the header's badge **Draft**; the description changed in place and the SQL typed into, each saved on its own (**Saving…**, then **Draft · 2 changes**), and both there after a reload. **Deploy draft** and **Review and deploy** were not pressed, for the reason above.
