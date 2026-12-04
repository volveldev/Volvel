---
"@volvel/sdk": minor
---

### For operators

- **Models can run without asking in Auto.** On the **AI assistant** screen, the list of runs the assistant may start without asking now takes models and model folders too, as well as flows and scripts. **Add a flow, script or model** offers each model deployed in the workspace and each folder a model is in. A listed folder covers every model in it, including models deployed there later. A model is listed by its ID, so it stays on the list when it is renamed and leaves the list when it is removed. The settings route takes a folder as `{workspaceId, folder}` in `runWithoutAsking`.

### For tenant developers

- **In Auto, the assistant runs listed models without a card.** A model a tenant admin listed, or a model in a listed folder, runs by itself in Auto, and the chat and the audit log say Auto ran it, as for a script. A run of several models, such as a model with what reads it, goes without a card only when every model it runs is listed. Otherwise it waits on its card, which says which models are not listed.
