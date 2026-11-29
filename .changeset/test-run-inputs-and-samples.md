---
"@volvel/sdk": minor
---

### For operators

- **Every step of a flow run keeps what it was given.** A set, branch, join, delay, approval,
  respond or fail step now stores the input its expressions came to, before it acts, so a step
  that fails still shows the part that was worked out. The run page shows it as the step's input.
  A large input goes to storage like an output does, and counts in the run's storage. Runs made
  before this show what they showed before. A migration adds the columns.
- **Samples of a flow's start are kept in the database** and travel with a tenant export and
  import. A start keeps at most 20, and they go with the flow when it is deleted.
- **A test run's approval can be decided by the person who started it**, and the approvals lists
  say it was decided in a test run, not in the console.

### For tenant developers

- **`POST …/flow-runs/:id/approvals/:node/test-decision`** decides an approval of your own test
  run as yourself, without being on the approver list. It needs `flow_run:write` and that you
  started the run. A run of the deployed flow answers 409, and a test run someone else started
  answers 403. A decision made this way has `via: "test"`, and its audit entry has `test: true`.
- **`GET`, `POST` and `DELETE …/flow-samples`** list, keep and delete named samples of a start.
  Keep one from a run (`flowRunId`) or typed (`input`); it is checked against the start's schema
  and kept with secret-looking values masked. A name already used answers 409 naming the old one,
  so saving twice leaves one. The audit log has two new actions, `flow.sample_saved` and
  `flow.sample_deleted`.
