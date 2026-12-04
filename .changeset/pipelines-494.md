---
"@volvel/sdk": patch
---

### For tenant developers

- **A derived table's History says what its last run wrote.** It no longer says "Not run yet." above runs that ended. A model whose runs the screen does not know says nothing about them.
- **A model's Read by says what each run writes** when there is no draft, instead of "Once deployed, this draft changes 1 table."
- **Build › Pipelines without the permission to read model runs** says so, and shows no status, rather than calling every model Never built.
- **A run whose tests failed keeps its counts.** The run's page shows the rows read from each input and the rows the SELECT gave, and says nothing was kept. In the API, `rows.inserted`, `rows.updated` and `rows.deleted` of such a run are `null`.
- **A run past `MODEL_TEMP_FILE_LIMIT_MB`** says that setting stopped it, not "an error of Volvel's own".
- **Runs:** **Cancel N queued** counts only the script runs it cancels, and **Cancel by age…** is offered only to someone it can cancel runs for. A model run's target is no longer cut short at 1440 px. `GET …/activity` also answers `kindStateCounts`.
- **The model editor:** Ctrl+Enter in the SQL previews as many rows as **Rows to preview** says, and a new test or a merge key is not offered a column the SQL no longer gives.
- **The search palette** names a run's kind once: "Model run · sandbox · succeeded". The search API's `hint` for a run is its status alone.
- **The CLI:** `volvel run <model> --to <model>` names the `--to` model that is not deployed, and `volvel runs <id>` shows a pipeline run, with how each model ended, as Ctrl+C during `volvel run` suggests.
- **`volvel deploy`** no longer says a console take-over is undone for a model moved from its file to code, and a removed model's file brought back says its table comes back with its rows.
