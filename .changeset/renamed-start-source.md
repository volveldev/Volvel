---
"@volvel/sdk": patch
---

### For tenant developers

- **A start step that you rename while its trigger source runs still gets the source's answer.**
  This holds when the step keeps its `key`, or when you give it its old name as its `key`. The
  answer starts the flow from the renamed step. If the step is gone, nothing starts, and the output
  of the source's run says so.
