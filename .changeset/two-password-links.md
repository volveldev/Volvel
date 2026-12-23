---
"@volvel/sdk": patch
---

### For operators

- **When two password links of the same end user are used at the same moment, the second one says that it no longer works.** Before, it answered with a server error. The first link sets the password. An account that staff disable while its link is used now ends up disabled, without an error.
