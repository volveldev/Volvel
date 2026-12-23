---
"@volvel/sdk": patch
---

### For tenant developers

- **A role or a binding that you remove through the API stays removed.** This is the `DELETE` of a
  resource. Before, the role or the binding came back in a clone of the workspace, and after a
  deploy of drafts or of code alone. A change through `PUT` now stays too.
- **A clone asks about the roles and bindings that the workspace has now.** Before, Volvel also
  asked for the permissions of a role that was in the deployed version and was removed since.
