---
"@volvel/cli": patch
---

### For tenant developers

- **`volvel tenant export` and the Export screen now say the same about what an export holds.** Your own script or flow can return a value, pass it between steps or write it into a file. The export holds that value as given, in plain text, even if it is a secret. Volvel masks the secret where it shows the value. The command prints this in short lines, and the "Export a tenant" page gives each line.
