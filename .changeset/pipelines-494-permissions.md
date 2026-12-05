---
"@volvel/sdk": patch
---

### For tenant developers

- **New model is offered only to someone who may make one.** Build › Pipelines (its header, its empty state and a folder's **New model here**), a table's **New model reading this**, and the model editor's page for a model that is not there no longer offer a new model without `resource:write`, the permission the editor's Save takes. The empty state says who adds models instead.
- **The pipeline graph's "Only failing or stale" filter** is not offered when the runs of the models cannot be read, as nothing is known to be failing or stale. The notice above the graph says why.
