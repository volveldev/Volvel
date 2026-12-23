---
"@volvel/sdk": patch
---

### For operators

- **`volvel tenant import` waits until the import is done.** Before, the command stopped after 5
  minutes. The instance finished the import, but the command did not show its report. A proxy in
  front of Volvel can still end the connection sooner: the command then exits 6 and says where to
  look.

### For tenant developers

- **The CLI shows that a canceled run still goes on.** When you cancel a pipeline run, a model that
  saves its rows at that moment can still succeed. `volvel runs <id>` and `volvel logs <id>` now say
  "Not all of its models have ended yet." until the run ends.
