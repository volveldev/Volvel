---
"@volvel/sdk": patch
---

### For tenant developers

- **Build › Pipelines opens a pipeline's models right under its row.** The chevron shows each
  model in the order they run, with what it does, what starts it ("Every day at 02:00", "After
  vetbase/visits"), its last run and its tests, and Edit. Only the rows below move. The open
  pipelines are kept in the address (`?open=vetbase,revenue`), so a reload or a shared link keeps
  them open. Each row says what starts the pipeline, its last run, its next run and where it lives
  (Repository, Console or Both, counting its `pipeline.yaml`). A search finds a pipeline by its
  name or description, and a model or table inside a pipeline, which it opens with the match
  marked. **Needs attention** keeps the pipelines with a model failing or behind.
- **New pipeline** asks for a name and what it is for, and saves a draft of its `pipeline.yaml`.
  The new pipeline opens in the list, with the way to add its first model.
- The console says "In the repository" and "In the console" with an icon, and never breaks the
  word inside the tag on a narrow screen.
