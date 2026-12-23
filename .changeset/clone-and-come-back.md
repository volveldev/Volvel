---
"@volvel/sdk": patch
---

### For operators

- **A cloned workspace keeps what you paused, the time zone and the limit on model runs.** Before,
  a model that you paused by itself was not paused in the copy, and it ran after you resumed the
  triggers of the copy. The copy also used UTC. Volvel does not change copies that you already
  made: look at their paused models and their time zone.
- **You can import a tenant into the database location that it had before.** This is about a tenant
  that you deleted with **Delete anyway** while its database did not answer. First, drop the
  schemas that the audit log names. Then import the tenant. Before, Volvel refused the import with
  "That already exists." If a schema is still there, the answer now names it.
