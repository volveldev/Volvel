---
"@volvel/sdk": patch
---

### For tenant developers

- **Two tables of one workspace that are saved at the same moment are both made.** Before, one of the
  two requests could fail with "That already exists." or with an internal error, and you had to send
  it again.
