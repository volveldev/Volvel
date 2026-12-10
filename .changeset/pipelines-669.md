---
"@volvel/sdk": patch
---

### For tenant developers

- **A model's tests can be run on its preview before it is deployed, and an SQL test can be tried
  before it is added.** `POST …/models/preview` takes `tests`, in the shape a model's `tests`
  holds. Each test runs over the whole result of the SELECT, with `this` bound to it, and nothing
  is written. The answer says, for each test, whether it passed, how many rows break it, up to 20
  of them, and why a test could not be answered: the deploy's words for a test it would refuse,
  Postgres's words for SQL that fails, or that the preview reached the SQL time limit first. The
  preview reads the rows you can see, and a run of an incremental or partitioned model tests only
  its window, so the answer says `readAs: "caller"` and `scope: "whole_result"`. The assistant
  tries a model's tests the same way before it proposes the model.
