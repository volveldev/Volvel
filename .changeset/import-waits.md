---
"@volvel/sdk": patch
---

### For operators

- **`volvel tenant import` waits until the import is done.** Before, the command stopped after 5
  minutes. The instance finished the import, but the command did not show its report. A proxy in
  front of Volvel can still end the connection sooner: the command then exits 6 and says where to
  look.
