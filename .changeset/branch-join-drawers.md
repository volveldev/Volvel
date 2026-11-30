---
"@volvel/sdk": patch
---

### For tenant developers

- **A Branch reads as where it goes.** Its drawer says "Goes to `approve` when
  `quote · needs_approval` is true, otherwise to `place`." Its cases are listed in the order they
  are tried, each with its place ("1st") and its condition, and are put in order by dragging the
  handle or with Alt+↑ and Alt+↓. Under THEN, each way out (each case, otherwise, If it fails) is
  one row with the step it goes to and that step's icon. The card on the canvas says its case.
- **A case is edited beside its row.** The value's type decides what is offered: is true or is
  false for a yes/no value, is more than or is between for a number, is, contains or starts with
  for text. "+ And" and "+ Or" add a condition, "Write as an expression" takes you to the field,
  and the last test run says whether the run went this way. On a phone the editor is a sheet.
- **A Join says what it waits for, and why it is a problem.** It lists the paths that come in
  and what each gave. A join with only one path says so in red, in its sentence and under WAITS
  FOR. To go on as soon as one path arrives, connect the paths straight to the next step.
