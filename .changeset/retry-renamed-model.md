---
"@volvel/sdk": patch
---

### For tenant developers

- **You can run a pipeline run again after one of its models was renamed.** Before, Volvel looked for the model at its old path and answered that it was not found. If another model had that path, Volvel ran the other model. Now it runs the model that ran before, at its new path. This is also true for a pipeline that was renamed. If a model moved to another pipeline, a new run of its old pipeline leaves it out, and the page of the run names it. If the model was deleted, Volvel says so and runs nothing.
