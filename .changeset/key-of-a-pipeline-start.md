---
"@volvel/sdk": minor
---

### For tenant developers

- **An idempotency key that already started one model or pipeline does not hide the start of
  another.** Before, `POST …/models/run` with a used key always returned the first run. The other
  model or pipeline did not run, and nothing told you. Now a different request with a used key gets
  the error 409. The error says what the key started. The same request with the same key still
  returns the first run.
- **A repeat of `POST …/models/run` now answers 200, not 201.** Scripts and flows already do this. The
  audit log gets no second entry for the start.
- **What to do.** If your program uses one key for more than one model, pipeline or range, give each
  of them its own key. If your program checks for 201, let it accept 200 too.
