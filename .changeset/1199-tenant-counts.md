---
"@volvel/sdk": patch
---

### For operators

- **A person who can open one workspace only no longer causes a refused request on each screen.**
  Before, each screen of the console asked for the tenant's counts, which this person cannot read.
  The browser's console then showed an error. Now only the tenant's **Overview** asks for them.
