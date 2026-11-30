---
"@volvel/sdk": minor
---

### For tenant developers

- **A test run shows what happened where it happened.** In the flow builder, a banner over the
  canvas says what the test run is doing ("The test run is waiting at `approve`, started by `low`
  with the sample 'Amoxicillin low'") and offers **Approve as me**, **Refuse as me** and **Stop**.
  Every step shows its state, the connections the run went down are drawn strong, and the rest are
  dashed, with **not reached** on the steps it did not get to.
- **A step shows what it got and what it gave.** Choose a step to read its input and output as
  rows with their types, its log, and to **Run from this step again** or **Save as a sample**.
  A sample is the input a test started with, kept for its start; the test panel's **Use a sample**
  fills the form from one.
- **The test run is in the address.** A reload, Back or a pasted link shows the same run and the
  same chosen step.
