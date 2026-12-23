---
"@volvel/sdk": patch
---

### For tenant developers

- **A flow is not deployed while the name of a value is refused.** This is for a name in a Set values
  step that is empty or used twice. The flow editor lists it as a problem, and Deploy names the step
  and the row. Before, the flow was deployed with the earlier name
  of the value.
- **The refused name is still there when you come back to the step.** Before, the editor forgot it
  when you selected another step. If you leave the editor, it asks first, because the draft does not
  hold that name.
- **"Go to the first" puts the cursor in the field on a narrow screen too.** Before, the settings of
  the step opened, but at times the cursor was not in the field.
