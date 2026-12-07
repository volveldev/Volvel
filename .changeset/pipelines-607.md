---
"@volvel/sdk": patch
---

### For tenant developers

- **Reading a large source's tables no longer fails.** "Read the tables again" in the extract
  editor used to fail for a schema of more than about 250 tables, because the worker's answer was
  too large. A worker now lists the schema's tables by name first, then reads their columns in
  parts of at most 200 tables, and the editor waits for every part. Tables gone from the source
  are found from the full list, at any size.
