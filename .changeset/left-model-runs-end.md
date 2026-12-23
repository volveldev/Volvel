---
"@volvel/sdk": patch
---

### For tenant developers

- **A model run no longer stays Running after its code or its read ended.** This happened when a
  control plane stopped, or lost its database, at the moment that the work ended. Each later run of
  the model then waited. Volvel now looks for such runs each minute and ends them as failed, with the
  reason that the worker gave. This also ends the ones that hang now.
