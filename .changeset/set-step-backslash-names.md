---
"@volvel/sdk": patch
---

### For tenant developers

- **A Set step value with a backslash in its name now works in later steps.**
  For later steps, the console showed an expression such as `calc['a\b']`, and that expression did
  not find the value. Now the console shows `calc['a\\b']`.
