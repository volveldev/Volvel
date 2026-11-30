---
"@volvel/sdk": minor
---

### For tenant developers

- **A test run names the sample it was started with**, even when two samples hold the same input,
  and after a reload. A run from one of its steps keeps the same sample. A test run started from a
  sample records it as `trigger.sample` (the sample's id); `POST …/test-runs` takes `sample`.
- **Run again starts from the run on screen.** After a reload, or with no sample chosen, the test
  form is filled with the input of the run shown, from the start it ran at, so **Run again** runs
  the same thing again.
- **A refused deploy or test counts each mistake once, and says what kind it is.** An expression
  that the check finds wrong and the instance's evaluator refuses is one line in Problems, not two,
  and the message says "1 type error" or "1 expression that does not parse" rather than "1 error".
- **Save as a sample asks for `flow:write`,** as the server always did: a sample is part of the
  flow's authoring. Someone without it sees the button switched off, with what it needs.
