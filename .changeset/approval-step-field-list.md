---
"@volvel/sdk": minor
---

### For operators

- **An approval step lists what the approver sees as fields.** Instead of typing a `{'clinic': trigger.clinic}` expression, you add rows of a label and a value, move them, and remove them. Fernhill's `approve` step opens as five rows. A detail you wrote by hand, or computed with a call, is left alone and shown as an expression, with a note that its fields are not listed.
- **The step shows the approval as the approver will see it.** After a test run, or with a saved sample, "The approver sees" shows the title, the line the queue shows and the detail the open approval shows, with the run's real values, drawn the way Operate draws them. With no run it shows each label and the kind of value, and says to run a test.
- **Who decides, how long to wait and where it is listed have their own place.** "Gives up after" says that the step then takes the gave up way, and "never" when it is empty. "Listed in" says "This workspace" or "This workspace and the tenant".
- **Each outcome says where it goes.** Approved, Refused and Gave up each have a list of steps to choose from, and the panel says what happens when none is chosen: approved ends the flow, refused and gave up fail the run. Gave up is shown only when the step gives up. "If it fails" is for real failures, such as the fields not working out.

### For tenant developers

- A flow's `detail` is still one CEL map. A field without a value yet is written as empty text (`'Reason': ''`) so that the map still holds it, and the editor lists it as a problem until it has a value.
