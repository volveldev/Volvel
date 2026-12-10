---
"@volvel/sdk": patch
---

### For tenant developers

- **A pipeline can say what it is for.** Put a `pipeline.yaml` in the pipeline's folder, with a
  `description`: `platform/vetbase/pipeline.yaml` describes the pipeline `vetbase`. The console
  shows the description with the pipeline and edits it, and `volvel pull` writes it back to the
  same file. The file is optional: a folder of models without one is a pipeline, as before. A
  `pipeline.yaml` in a folder with no models, or with any key but `description`, is refused by
  `volvel build` and by the deploy. Its fields are on the pipeline kind's reference page.
