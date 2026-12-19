---
"@volvel/cli": patch
---

### For tenant developers

- **`volvel tenant export` and the Export screen now say the same about secrets in an export.** Your
  script or flow can return a value, pass it between steps or write it into a file. The export holds
  that value as given, in plain text, also for a secret. Volvel masks the secret only where it shows
  the value. The command prints this in short lines, and the "Export a tenant" page explains each
  line.
