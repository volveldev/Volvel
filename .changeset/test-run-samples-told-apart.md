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
- **Samples need what building the flow needs.** Keeping or deleting a sample needs
  `resource:write` in the workspace, and reading them `resource:read`, as a flow's draft does
  (it was `flow:write` and `flow:read`). So a developer who builds flows can keep samples.
  Someone without it sees **Save as a sample** switched off, with what it needs.

### For operators

- **`…/flow-samples` asks `resource:read` and `resource:write` at the workspace** instead of
  `flow:read` and `flow:write`. A role that held `flow:write` alone, without `resource:write`, can
  no longer keep samples; the built-in roles that build flows hold `resource:write`.
