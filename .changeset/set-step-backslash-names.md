---
"@volvel/sdk": patch
---

### For tenant developers

- **A Set step value with a backslash in its name is read correctly.** The console showed later steps an expression such as `calc['a\b']`, and that expression did not find the value. Now the console shows `calc['a\\b']`.
