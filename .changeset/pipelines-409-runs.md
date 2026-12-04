---
"@volvel/sdk": minor
---

### For tenant developers

- **The assistant runs models.** Ask it to run a model, alone, with every model that reads it, or only the models on the way to the ones you name. Its card names each model in the order they run, and nothing runs until you press **Do it**, in Auto too, unless a tenant admin listed each model it runs. Once done, the card shows how the run is going and links to the pipeline run, which records that it was started from the assistant, by you. It needs `model_run:write` in the workspace.
- **The assistant says how a derived table stands.** When it tells you which model builds a table, it also says the model's status and its last run: how it ended, when, the rows it wrote and a link to its pipeline run. Only for someone who may read the model's runs (`model_run:read`).
