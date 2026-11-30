---
"@volvel/sdk": minor
---

### For tenant developers

- **The flow pages say how 0.8 builds a flow.** The flow editor's page (the one F1 opens in
  the editor) covers the direction, the add-step picker, the inspector's sections, the expression
  editor, problems and test runs. The pages on steps, starts and expressions say what each step
  gives, the short paths and reserved names, and what a deploy may refuse and what it never does.
  Two pages are new: the how-to **Fix a flow the editor marks** and the explanation **How the
  editor checks a flow**. The tutorial **Your first approval flow** is rewritten for the new editor.
- **Typing a field's value an approval shows no longer turns the fields into one expression.** A
  value half typed, such as `trigger.`, used to make the whole detail an expression and close the
  box being typed in. The fields now stay fields until the value is finished.
- **Fernhill's `inventory/reorder` is written as 0.8 writes a flow**: drawn top to bottom, read by
  short paths (`quote.total`), with one input for each field of a script, and its approval's three
  outcomes. Setting Fernhill up keeps a sample, "Amoxicillin low", for its event start, so a test
  run and the editor's suggestions have data from the first look.
- The descriptions of an approval and a wait in the generated reference are corrected: `approved`
  with no connection ends that path well, and only `refused` and `timed_out` with none fail the
  flow; `timeoutSeconds` ends by `timed_out` rather than failing; a wait's `until` may give text
  that is a date as well as a moment.

### For operators

- Nothing to do for this change. The flow pages of the documentation served at `/docs` describe the
  0.8 builder, and the help a person opens from the flow editor is its page.
