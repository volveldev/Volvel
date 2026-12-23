---
"@volvel/sdk": patch
---

### For operators

- **Two people can change different settings of a workspace at the same moment.** Volvel now keeps
  both changes. Before, one change sometimes undid the other, although both people saw that their change
  was saved. For example, a new name was able to turn paused triggers on again.
