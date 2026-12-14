---
"@volvel/sdk": minor
---

### For tenant developers

- **On the graph of a pipeline run, each sub-pipeline's frame holds only its own models.** The
  graph puts the parent's models above or below the frame, and no card covers the frame's title.
  The models still run from left to right in the order they read each other. A line from a model
  outside the frame goes to the frame's edge. This is also true for a backfill, and for a run
  with sub-pipelines inside sub-pipelines.
