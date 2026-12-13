---
"@volvel/sdk": minor
---

### For operators

- **If a tenant's work writes during its deletion, the deletion no longer fails with a 500
  error.** Before, the deletion and the instance's write of figures, once a minute, sometimes
  waited for each other. Postgres then stopped the deletion with "deadlock detected". Now the
  figures of a tenant that is being deleted wait for the next write.
- **A deletion that meets a write tries once more, then refuses with a 409 error.** The error
  says "Work in this tenant was still writing, so nothing was deleted. Try again in a minute."
  The deletion of a workspace does the same. Nothing is deleted, and you can send the request
  again.
- **A cancel of a pipeline run that ended a moment before answers with the run.** Before, it
  answered with a 500 error. The Fernhill example's `setup.mjs --reset` now cancels the
  tenant's pipeline runs too, before it deletes the tenant.
