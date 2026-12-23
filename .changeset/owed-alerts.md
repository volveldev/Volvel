---
"@volvel/sdk": patch
---

### For operators

- **A failure alert is sent also when Volvel stops just after the run failed.** Before, a restart at
  that moment lost the alert, and nobody was told. Now Volvel looks each minute for failures of the
  last hour that nobody was told of, and sends their alert once. Flows and pipelines are included.
  Triggers that listen for `platform/run-failed` start too.
