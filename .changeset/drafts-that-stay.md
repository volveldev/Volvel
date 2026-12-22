---
"@volvel/sdk": patch
---

### For tenant developers

- **A draft that only changes a title stays until you deploy it.** Before, it disappeared when
  someone deployed another draft, and the new title was lost.
- **A draft that deletes a resource stays until you deploy it.** Before, a deploy of another draft
  removed it when the resource was written straight to the workspace, for example through the API.
  The resource stayed, and nobody saw that the delete did not happen.
