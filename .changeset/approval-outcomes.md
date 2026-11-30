---
"@volvel/sdk": minor
---

### For operators

- **An approval leaves by what was decided.** It has three ways out, `approved`, `refused` and
  `timed_out`, each a connection you draw from it, as a branch has its cases. A refusal or a timeout
  is no longer a failure: the step succeeds, and the flow carries on down the connection for it.
  An outcome with no connection still ends the flow as failed, with the same words as before
  ("Rejected: …", "Nobody decided before the approval timed out."). The error connection is now only
  for a real failure, such as a detail that cannot be worked out, and a refusal or a timeout never takes it.
- **A flow that follows an approval can read who decided.** `steps.<name>.output.decided_by` is
  `{ type, id, name }`, and null when the approval timed out. The output also says `outcome`.
- **Upgrading rewrites the flows you have stored.** An approval's connection that said nothing becomes
  `approved`. Its error connection, which used to catch a refusal and a timeout alike, becomes two
  connections to the same step, `refused` and `timed_out`, so a flow behaves as it did. An approval
  with no error connection gets none. A flow that relied on that error connection to catch a detail
  that could not be worked out loses that path: connect its error path again. Decided approvals in
  the history are listed as approved, refused or timed out as before. A run that is waiting for a
  decision when you upgrade still continues. Bundles uploaded by an older CLI are accepted and upgraded
  the same way.

### For tenant developers

- **Say which outcome each connection out of an approval is.** In a flow file, `output: approved`,
  `output: refused` or `output: timed_out`. In code, `["ask", "next", { when: "approved" }]`. `volvel build`
  and a deploy refuse a connection that says nothing, naming it and the three words.
- **`volvel upgrade [--dry-run]` rewrites your flow files** the way an upgrade rewrites stored flows,
  keeping their comments and the order of the file. A flow written in code with `defineFlow` is not rewritten:
  the command lists each connection to write by hand, by file and line. `--dry-run` lists and changes nothing.
- A flow that read `steps.<name>.error.message` for a refused approval now reads `steps.<name>.output.comment`.
