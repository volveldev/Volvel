---
"@volvel/sdk": minor
---

### For tenant developers

- **A flow whose expressions are certainly wrong is refused before it runs.** `volvel build`, a
  deploy and a test run from the builder check every expression of a flow against what its steps
  and starts give, and refuse it, naming the flow, the step, the field, what is wrong and where in
  the expression (`at 14-19`). What may now be refused:
  - a key a step does not return (`steps.quote.output.total` when `inventory/quote` gives
    `amount`): the message says what it does return;
  - a start field that is optional, or a field a step may not give, read without a guard. Write
    `.?name`, or check `has(...)` first;
  - a step read where it may not have run (after a branch, or on only one of the ways to here).
    Check `has(steps.name)` first. After a join of parallel steps, every one of them has run;
  - text added to a number, or a number to a whole number: write `1.0` for a number, or wrap one
    side in `int()` or `string()`;
  - a branch's `when` or an event start's `filter` that does not give true or false, a foreach
    `items` that is not a list, a wait's `until` that is not text or a moment, a response header
    that is not text.
- **A value whose type is not known is never refused.** A script with no declared `output`, a step
  that gives `any`, and an object whose keys are not declared are read as you like. A script whose
  output schema lists no properties declares nothing, and is read as untyped too. A flow with one
  start, no branch, approval or error path gives every one of its last steps to a flow that calls
  it as a sub-flow, so `steps.child.output.c.result` needs no guard there.
- A flow already deployed keeps running; only a new deploy that contains it is refused. A test run
  is refused for the flow that is run and the drafts in it, not for another flow's latent error.
  The examples (Fernhill, Acme, stress, higher-ed devices) build without changes.

### For operators

- **A deploy, an upload and a test run answer 400 for a flow with a certain type error**, one
  `{ path, message }` for each, with the same text `volvel build` prints. Nothing is deployed and
  no run starts. A flow that is deployed already is never stopped.
